// Batch chat import: grouping, canonical hash and capacity. Synthetic text only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_BATCH, canonicalChatText, chatCapacity, chatPartHash, groupParts } from "../../lib/ingest/chat-batch.ts";
import { INGEST_LIMITS } from "../../lib/ingest/limits.ts";

test("groups keep order and stay under the item and size bounds", () => {
  const parts = Array.from({ length: 60 }, (_, i) => ({ title: `t${i}`, text: "ن".repeat(i % 7 === 0 ? 190_000 : 500) }));
  const groups = groupParts(parts);
  assert.deepEqual(groups.flat(), parts, "nothing lost or reordered");
  for (const g of groups) {
    assert.ok(g.length >= 1 && g.length <= CHAT_BATCH.items);
    const size = g.reduce((s, p) => s + p.text.length + p.title.length, 0);
    assert.ok(size <= CHAT_BATCH.chars || g.length === 1);
  }
  // Tight bounds: a single oversized part still travels alone.
  const tight = groupParts(parts.slice(0, 4), { ...CHAT_BATCH, items: 2, chars: 1_100 });
  assert.deepEqual(tight.map((g) => g.length), [1, 2, 1]);
  assert.ok(CHAT_BATCH.items * INGEST_LIMITS.pasteChars > CHAT_BATCH.chars, "size bound is the binding one for long parts");
  assert.ok(CHAT_BATCH.chars < 4.5 * 1024 * 1024 / 1.3, "fits the 4.5 MB action body with JSON overhead");
});

test("canonical text masks secrets and normalises; the hash is stable and matches the stored form", async () => {
  const key = "sk-" + "C".repeat(24);
  const raw = `  سطر أول  \r\nمفتاح ${key}\r\n`;
  const canon = canonicalChatText(raw);
  assert.equal(canon, "سطر أول\nمفتاح [secret removed]");
  assert.equal(canonicalChatText(canon), canon, "idempotent: masking twice changes nothing");
  assert.equal(await chatPartHash(raw), await chatPartHash(canon));
  assert.notEqual(await chatPartHash(raw), await chatPartHash(raw + " x"));
});

test("capacity respects both the hourly and the daily bound", () => {
  assert.equal(chatCapacity(25, 0, 0), 25);
  assert.equal(chatCapacity(25, CHAT_BATCH.perHour - 10, 0), 10);
  assert.equal(chatCapacity(25, 0, CHAT_BATCH.perDay - 3), 3);
  assert.equal(chatCapacity(25, CHAT_BATCH.perHour + 5, 0), 0);
});
