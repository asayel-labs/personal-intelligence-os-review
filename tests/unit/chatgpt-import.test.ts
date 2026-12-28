// ChatGPT export parser. Synthetic export only: the persona is fictional.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  PART_CHARS,
  conversationKey,
  dedupKey,
  isoFromEpoch,
  luhnValid,
  maskSecrets,
  sensitiveKinds,
  parseChatExport,
  sha256Hex,
  since,
  storedConversation,
  toSourceTexts,
} from "../../lib/ingest/chatgpt.ts";
import { conversationFiles } from "../../lib/ingest/chat-zip.ts";
import { INGEST_LIMITS } from "../../lib/ingest/limits.ts";

const T0 = 1_717_000_000; // 2024-05-29T16:26:40Z

function node(id: string, parent: string | null, children: string[], role: string | null, text: string | null, t?: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    parent,
    children,
    message:
      role === null
        ? null
        : {
            author: { role },
            create_time: t ?? null,
            content: { content_type: "text", parts: text === null ? [] : [text] },
            metadata: extra,
          },
  };
}

/** One conversation with an edited (abandoned) branch, a system node, a hidden node and a tool node. */
function conversation(title = "خطة التخرج") {
  return {
    title,
    conversation_id: "conv-1",
    create_time: T0,
    update_time: T0 + 600,
    current_node: "a2",
    mapping: {
      root: node("root", null, ["sys"], null, null),
      sys: node("sys", "root", ["hid"], "system", "You are ChatGPT", T0),
      hid: node("hid", "sys", ["u1"], "user", "custom instructions", T0, { is_visually_hidden_from_conversation: true }),
      u1: node("u1", "hid", ["a1", "a1-old"], "user", "أعمل على مشروع تخرج عن الري الذكي", T0 + 10),
      "a1-old": node("a1-old", "u1", [], "assistant", "OLD BRANCH — must not appear", T0 + 15),
      a1: node("a1", "u1", ["tool"], "assistant", "يبدو مشروعاً رائعاً. ربما تحبين الزراعة.", T0 + 20),
      tool: node("tool", "a1", ["u2"], "tool", "tool output", T0 + 25),
      u2: node("u2", "tool", ["a2"], "user", "قررت استخدام حساسات رطوبة التربة", T0 + 30),
      a2: node("a2", "u2", [], "assistant", "قرار جيد.", T0 + 40),
    },
  };
}

test("parses the active branch only: user + assistant text, no system/tool/hidden/edited nodes", () => {
  const r = parseChatExport(JSON.stringify([conversation()]));
  assert.ok(r.ok);
  const [c] = r.conversations;
  assert.equal(c.title, "خطة التخرج");
  assert.equal(c.id, "conv-1");
  assert.deepEqual(
    c.messages.map((m) => m.role),
    ["user", "assistant", "user", "assistant"],
  );
  assert.ok(!c.messages.some((m) => /OLD BRANCH|tool output|ChatGPT|custom instructions/.test(m.text)));
  assert.equal(c.userCount, 2);
  assert.equal(c.assistantCount, 2);
  assert.equal(c.created, "2024-05-29T16:26:40.000Z");
  assert.equal(c.messages[0].time, isoFromEpoch(T0 + 10));
});

test("assistant replies are excluded by default and labelled when included", () => {
  const r = parseChatExport(JSON.stringify([conversation()]));
  assert.ok(r.ok);
  const c = r.conversations[0];
  const [userOnly] = toSourceTexts(c, false);
  assert.doesNotMatch(userOnly.text, /ربما تحبين الزراعة/);
  assert.match(userOnly.text, /قررت استخدام حساسات/);
  assert.match(userOnly.text, /Contains only the owner's messages/);
  assert.match(userOnly.text, /2024-05-29T16:27:10\.000Z · Owner \(user message\)/, "message dates are kept");

  const [withReplies] = toSourceTexts(c, true);
  assert.match(withReplies.text, /ChatGPT reply \(assistant text, not a statement by the owner\)\]\nيبدو مشروعاً رائعاً/);
  assert.match(withReplies.text, /Only the owner's messages can state facts about the owner/);
  assert.match(withReplies.title, /^ChatGPT · خطة التخرج$/);
});

test("falls back to the newest leaf when current_node is missing; rejects non-exports; never throws", () => {
  const c = conversation();
  delete (c as Partial<typeof c>).current_node;
  const r = parseChatExport(JSON.stringify([c]));
  assert.ok(r.ok);
  assert.equal(r.conversations[0].messages.at(-1)?.text, "قرار جيد.");

  assert.deepEqual(parseChatExport("{not json"), { ok: false, error: "not_json" });
  assert.deepEqual(parseChatExport("[]"), { ok: false, error: "empty" });
  assert.deepEqual(parseChatExport('{"a":1}'), { ok: false, error: "not_export" });
  assert.deepEqual(parseChatExport('[{"title":"x"}]'), { ok: false, error: "not_export" });

  // A parent cycle must terminate.
  const loop = { title: "loop", current_node: "x", mapping: { x: node("x", "y", [], "user", "a", T0), y: node("y", "x", ["x"], "user", "b", T0) } };
  const l = parseChatExport(JSON.stringify([loop, "junk"]));
  assert.ok(l.ok);
  assert.equal(l.conversations[0].messages.length, 2);
  assert.equal(l.skipped, 1);
});

test("secrets are always masked; sensitive patterns flag the conversation", () => {
  const key = "sk-" + "A".repeat(24);
  assert.deepEqual(maskSecrets(`my key is ${key} ok`), { text: "my key is [secret removed] ok", masked: true });

  const c = conversation();
  c.mapping.u2 = node("u2", "tool", ["a2"], "user", `بريدي noura@example.com وكلمة المرور عندي ${key}`, T0 + 30);
  const r = parseChatExport(JSON.stringify([c]));
  assert.ok(r.ok);
  const conv = r.conversations[0];
  assert.ok(!conv.messages.some((m) => m.text.includes(key)), "the key never reaches the stored text");
  for (const k of ["email", "password", "secret"] as const) assert.ok(conv.sensitive.includes(k), k);

  const clean = parseChatExport(JSON.stringify([conversation()]));
  assert.ok(clean.ok);
  assert.deepEqual(clean.conversations[0].sensitive, []);
});

test("dedup key ignores title and whitespace, and depends on the stored roles", async () => {
  const a = parseChatExport(JSON.stringify([conversation("A"), conversation("B")]));
  assert.ok(a.ok);
  const [x, y] = a.conversations;
  assert.equal(await sha256Hex(dedupKey(x, false)), await sha256Hex(dedupKey(y, false)));
  assert.notEqual(dedupKey(x, false), dedupKey(x, true));
  assert.match(await sha256Hex("abc"), /^ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad$/);
});

test("long conversations split at message boundaries into parts that fit the intake limit", () => {
  const big = "ن".repeat(60_000);
  const c = conversation();
  c.mapping.u1 = node("u1", "hid", ["a1"], "user", big, T0 + 10);
  c.mapping.u2 = node("u2", "tool", ["a2"], "user", big + big + big, T0 + 30); // one message > PART_CHARS
  const r = parseChatExport(JSON.stringify([c]));
  assert.ok(r.ok);
  const parts = toSourceTexts(r.conversations[0], false);
  assert.ok(parts.length >= 2);
  for (const [i, p] of parts.entries()) {
    assert.ok(p.text.length <= INGEST_LIMITS.pasteChars, `part ${i} fits`);
    assert.ok(p.title.length <= INGEST_LIMITS.titleChars);
    assert.match(p.text, new RegExp(`part ${i + 1}/${parts.length}`));
  }
  const total = parts.map((p) => (p.text.match(/ن/g) ?? []).length).reduce((s, n) => s + n, 0);
  assert.equal(total, 240_000, "no text lost in splitting");
  assert.ok(PART_CHARS < INGEST_LIMITS.pasteChars);
});

test("card numbers are flagged only when the Luhn checksum holds (timestamps and ids are not)", () => {
  assert.ok(luhnValid("4111111111111111"));
  assert.ok(!luhnValid("4111111111111112"));
  assert.deepEqual(sensitiveKinds("البطاقة 4111 1111 1111 1111"), ["card"]);
  assert.deepEqual(sensitiveKinds("طلب رقم 4111 1111 1111 1112 و 1764750000123"), []);
});

// ── Claude's export, ZIP files and conversations that went on ───────
const claude = {
  uuid: "11111111-2222-4333-8444-555555555555", name: "خطة الورقة", created_at: "2026-10-01T08:00:00Z", updated_at: "2026-10-01T09:00:00Z", account: { uuid: "x" },
  chat_messages: [
    { uuid: "a", parent_message_uuid: "0", sender: "human", text: "copy", created_at: "2026-10-01T08:00:00Z", content: [{ type: "text", text: "أريد نشر الورقة" }] },
    { uuid: "old", parent_message_uuid: "a", sender: "assistant", text: "ABANDONED", created_at: "2026-10-01T08:01:00Z", content: [{ type: "text", text: "ABANDONED" }] },
    { uuid: "b", parent_message_uuid: "a", sender: "assistant", text: "", created_at: "2026-10-01T08:02:00Z", content: [{ type: "thinking", thinking: "HIDDEN" }, { type: "tool_use", input: "HIDDEN" }, { type: "text", text: "اقتراح المساعد" }] },
    { uuid: "c", parent_message_uuid: "b", sender: "human", text: "قررت مؤتمر العام القادم", created_at: "2026-10-01T08:30:00Z", content: [] },
  ],
};

test("Claude export: text of both sides, labelled; other blocks and abandoned branches dropped", () => {
  const r = parseChatExport(JSON.stringify([claude, { uuid: "e", name: "", chat_messages: [] }]));
  assert.ok(r.ok);
  assert.equal(r.skipped, 1);
  const c = r.conversations[0];
  assert.deepEqual([c.from, c.title, c.userCount, c.assistantCount], ["Claude", "خطة الورقة", 2, 1]);
  const own = toSourceTexts(c, false)[0];
  assert.ok(own.title.startsWith("Claude · ") && own.text.includes("قررت مؤتمر") && !own.text.includes("اقتراح المساعد"));
  const all = toSourceTexts(c, true)[0].text;
  assert.match(all, /Claude reply \(assistant text, not a statement by the owner\)\]\nاقتراح المساعد/);
  assert.doesNotMatch(all, /HIDDEN|ABANDONED|ChatGPT/);
});

test("a conversation that went on: only what is new is stored, and an unchanged one adds nothing", () => {
  const first = parseChatExport(JSON.stringify([claude, conversation()]));
  assert.ok(first.ok);
  for (const c of first.conversations) for (const all of [true, false]) {
    const head = storedConversation(toSourceTexts(c, all)[0].text)!;
    assert.equal(head.key, conversationKey(c, all));
    assert.equal(since(c, head.until).messages.length, 0);
  }
  const later = { ...claude, updated_at: "2026-11-02T10:00:00Z", chat_messages: [...claude.chat_messages, { uuid: "d", parent_message_uuid: "c", sender: "human", text: "NEWLINE", created_at: "2026-11-02T10:00:00Z", content: [] }] };
  const r = parseChatExport(JSON.stringify([later]));
  assert.ok(r.ok);
  const text = toSourceTexts(since(r.conversations[0], "2026-10-01T09:00:00.000Z"), false)[0].text;
  assert.ok(text.includes("NEWLINE") && !text.includes("أريد نشر"));
  assert.equal(storedConversation("a pasted note"), null);
});

test("ZIP: conversation files are found, in order; anything else and oversize are refused", async () => {
  const zip = (files: [string, string, boolean][]) => {
    const parts: Buffer[] = []; const dir: Buffer[] = []; let at = 0;
    for (const [name, text, packed] of files) {
      const n = Buffer.from(name); const raw = Buffer.from(text); const data = packed ? deflateRawSync(raw) : raw;
      const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(packed ? 8 : 0, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
      const d = Buffer.alloc(46); d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(packed ? 8 : 0, 10); d.writeUInt32LE(data.length, 20); d.writeUInt32LE(raw.length, 24); d.writeUInt16LE(n.length, 28); d.writeUInt32LE(at, 42);
      parts.push(h, n, data); dir.push(d, n); at += 30 + n.length + data.length;
    }
    const d = Buffer.concat(dir); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
    return new Blob([new Uint8Array(Buffer.concat([...parts, d, e]))]);
  };
  const z = zip([["conversations-10.json", "ten", true], ["user.json", "{}", true], ["x/conversations-2.json", "اثنان", false]]);
  assert.deepEqual(await conversationFiles(z, 1000), ["اثنان", "ten"]);
  assert.equal(await conversationFiles(z, 5), null);
  assert.equal(await conversationFiles(new Blob(["not a zip at all, just text"]), 1000), null);
  assert.deepEqual(await conversationFiles(zip([["photo.png", "x", true]]), 1000), []);
});
