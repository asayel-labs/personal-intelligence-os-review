// Past conversations from both assistants' export files, in a real browser: a Claude ZIP, the same file again,
// then a newer export in which one conversation went on. No model is called.
// Local stack only. Creates a synthetic account and removes it. Under a minute.
//   node tests/e2e/import-v2.mjs <outDir> <stack.env> [base]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { createClient } from "@supabase/supabase-js";
import { launch, newPage, signIn } from "./cdp.mjs";

const [out, stackFile, base = "http://localhost:3100"] = process.argv.slice(2);
const env = Object.fromEntries(readFileSync(stackFile, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.API_URL) || !/^http:\/\/localhost:\d+$/.test(base)) throw new Error("local stack only");
mkdirSync(out, { recursive: true });
const source = readFileSync(new URL("./screens.cjs", import.meta.url), "utf8");
const audit = source.slice(source.indexOf("function audit("), source.indexOf("async function focusVisible"));
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` — ${JSON.stringify(detail)?.slice(0, 700)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const must = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };

const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const stamp = Date.now().toString(36); const password = `Local-${stamp}-x9`; const email = `import-${stamp}@pios.local`;
const user = must(await admin.auth.admin.createUser({ email, password, email_confirm: true })).user;
const db = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
await db.auth.signInWithPassword({ email, password });

const msg = (id, sender, text, at) => ({ uuid: id, sender, text, created_at: at, content: [{ type: "text", text }] });
const chat = (n, extra = []) => ({ uuid: `claude-${n}`, name: `محادثة رقم ${n}`, created_at: "2026-10-01T08:00:00Z", updated_at: extra.length ? "2026-11-05T08:00:00Z" : "2026-10-01T08:05:00Z", chat_messages: [msg(`${n}a`, "human", `سؤال أول ${n} FIRST${n}`, "2026-10-01T08:00:00Z"), msg(`${n}b`, "assistant", `REPLYMARK ${n}`, "2026-10-01T08:05:00Z"), ...extra] });
const gpt = { title: "محادثة قديمة", conversation_id: "gpt-1", create_time: 1_780_000_000, update_time: 1_780_000_060, current_node: "u", mapping: { r: { id: "r", parent: null, children: ["u"], message: null }, u: { id: "u", parent: "r", children: [], message: { author: { role: "user" }, create_time: 1_780_000_000, content: { content_type: "text", parts: ["رسالة GPTMARK"] }, metadata: {} } } } };
const zip = (name, text) => {
  const n = Buffer.from(name); const raw = Buffer.from(text); const data = deflateRawSync(raw);
  const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
  const d = Buffer.alloc(46); d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(8, 10); d.writeUInt32LE(data.length, 20); d.writeUInt32LE(raw.length, 24); d.writeUInt16LE(n.length, 28);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + n.length, 12); e.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([h, n, data, d, n, e]);
};
const LABEL = "استيراد محادثات ChatGPT وClaude";
const b = await launch();
setTimeout(() => { console.log("FAIL the run took more than 80s"); b.close(); setTimeout(() => process.exit(1), 600); }, 80_000).unref();
try {
  // A fresh browser each time: what is known comes from the account, not from this device.
  const run = async (name, body, shot) => {
    const p = await newPage(b);
    await signIn(p, base, email, password); await p.goto(`${base}/ar/inbox`);
    await p.evaluate(`document.querySelector('details.ibx-add')?.setAttribute('open', ''); [...document.querySelectorAll('details.ibx-import')].find((d) => d.innerText.includes(${JSON.stringify(LABEL)})).open = true; localStorage.clear()`);
    await p.evaluate(`(() => { const box = [...document.querySelectorAll('details.ibx-import')].find((d) => d.innerText.includes(${JSON.stringify(LABEL)})); const input = box.querySelector('input[type=file]'); const t = new DataTransfer(); t.items.add(new File([Uint8Array.from(atob(${JSON.stringify(Buffer.from(body).toString("base64"))}), (c) => c.charCodeAt(0))], ${JSON.stringify(name)})); input.files = t.files; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const until = async (expr) => { for (let i = 0; i < 150; i++) { if (await p.evaluate(expr).catch(() => false)) return true; await sleep(100); } return false; };
    await until("document.querySelectorAll('.ibx-import-list li').length > 0");
    if (shot) { await p.shot(`${out}/import.png`); const x = await p.evaluate(`(${audit.trim().replace(/;$/, "")})(false)`); check("audit import", x.issues.length === 0, x.issues); }
    await p.evaluate("[...document.querySelectorAll('.ibx-import .ibx-submit button')].find((x) => !x.disabled)?.click()");
    await until("[...document.querySelectorAll('.ibx-import-status')].some((x) => x.innerText.includes('محفوظة'))");
    const status = await p.evaluate("[...document.querySelectorAll('.ibx-import-status')].map((x) => x.innerText).join(' ')");
    await p.close();
    return status;
  };
  const stored = async () => must(await db.from("source_chunks").select("content, sources!inner(title, kind)").eq("sources.kind", "chat"));
  let status = await run("claude-export.zip", zip("data/conversations.json", JSON.stringify([chat(1), chat(2)])), true);
  let all = await stored();
  check("a Claude ZIP is read as it came", all.length === 2 && all.every((c) => c.sources.title.startsWith("Claude · ")), { status, n: all.length });
  check("the assistant's replies stay out unless asked for", !JSON.stringify(all).includes("REPLYMARK"));
  status = await run("again.zip", zip("data/conversations.json", JSON.stringify([chat(1), chat(2)])));
  check("the same file again stores nothing", (await stored()).length === 2, status);
  status = await run("newer.json", JSON.stringify([chat(1, [msg("1c", "human", "SECONDMARK خبر جديد", "2026-11-05T08:00:00Z")]), chat(2)]));
  all = await stored();
  check("a newer file adds only what was said since", all.length === 3 && all.filter((c) => c.content.includes("FIRST1")).length === 1 && all.filter((c) => c.content.includes("SECONDMARK")).length === 1, { status, n: all.length });
  await run("conversations.json", JSON.stringify([gpt]));
  check("a ChatGPT file still works", (await stored()).some((c) => c.sources.title.startsWith("ChatGPT · ") && c.content.includes("GPTMARK")));
  check("nothing became knowledge by importing", must(await db.from("memories").select("id")).length === 0 && must(await db.from("proposals").select("id")).length === 0);
} catch (e) { check("the run completed", false, String(e?.stack ?? e)); } finally {
  await admin.auth.admin.deleteUser(user.id).catch(() => {});
  writeFileSync(`${out}/result.txt`, failed ? "failed" : "passed"); console.log(failed ? `${failed} failed` : "all passed");
  b.close(); setTimeout(() => process.exit(failed ? 1 : 0), 600);
}
