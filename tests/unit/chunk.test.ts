import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, type TextChunk } from "../../lib/ingest/chunk.ts";

function assertInvariants(text: string, chunks: TextChunk[], target: number) {
  chunks.forEach((c, i) => {
    assert.equal(c.idx, i);
    assert.equal(c.content, text.slice(c.charStart, c.charEnd), `chunk ${i} offsets`);
    assert.ok(c.content.length >= 1 && c.content.length <= target, `chunk ${i} length ${c.content.length}`);
    assert.ok(!/^\s|\s$/.test(c.content), `chunk ${i} is trimmed`);
    if (i > 0) {
      assert.ok(c.charStart > chunks[i - 1].charStart, "starts advance");
      assert.ok(c.charEnd > chunks[i - 1].charEnd, "ends advance");
      assert.ok(c.charStart <= chunks[i - 1].charEnd + 2, "no gap larger than a separator");
    }
  });
  // Every non-whitespace character is covered by some chunk.
  for (let p = 0; p < text.length; p++) {
    if (/\s/.test(text[p])) continue;
    assert.ok(chunks.some((c) => c.charStart <= p && p < c.charEnd), `char ${p} covered`);
  }
}

const sentenceEn = (i: number) => `Sentence number ${i} talks about the graduation project and its stack. `;
const sentenceAr = (i: number) => `الجملة رقم ${i} تتحدث عن مشروع التخرج واختيار قاعدة البيانات، ثم تنتهي هنا. `;

test("empty and whitespace-only text yields no chunks", () => {
  assert.deepEqual(chunkText(""), []);
  assert.deepEqual(chunkText("  \n\n\t "), []);
});

test("short text is one trimmed chunk with exact offsets", () => {
  const text = "\n  Hello world.  \n";
  const chunks = chunkText(text);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].content, "Hello world.");
  assert.equal(chunks[0].charStart, 3);
  assert.equal(chunks[0].charEnd, 15);
});

test("long English text: bounded chunks, exact offsets, full coverage, overlap", () => {
  const text = Array.from({ length: 200 }, (_, i) => sentenceEn(i)).join("");
  const chunks = chunkText(text, { target: 1000, overlap: 150 });
  assert.ok(chunks.length > 10);
  assertInvariants(text, chunks, 1000);
  // Chunks end on sentence boundaries when one is available.
  for (const c of chunks.slice(0, -1)) assert.match(c.content, /\.$/);
  // Consecutive chunks overlap.
  assert.ok(chunks.slice(1).every((c, i) => c.charStart < chunks[i].charEnd));
});

test("prefers paragraph breaks over sentence breaks", () => {
  const para = (i: number) => Array.from({ length: 6 }, (_, j) => sentenceEn(i * 10 + j)).join("").trim();
  const text = Array.from({ length: 8 }, (_, i) => para(i)).join("\n\n");
  const chunks = chunkText(text, { target: 1200, overlap: 0 });
  assertInvariants(text, chunks, 1200);
  for (const c of chunks.slice(0, -1)) assert.ok(text.slice(c.charEnd).startsWith("\n\n"), "ends at a paragraph break");
});

test("Arabic text splits at Arabic sentence enders (. ؟ ،) with exact offsets", () => {
  const text = Array.from({ length: 120 }, (_, i) => (i % 3 === 0 ? sentenceAr(i).replace(". ", "؟ ") : sentenceAr(i))).join("");
  const chunks = chunkText(text, { target: 800, overlap: 100 });
  assert.ok(chunks.length > 5);
  assertInvariants(text, chunks, 800);
  for (const c of chunks.slice(0, -1)) assert.match(c.content, /[.؟]$/);
});

test("text without any whitespace is hard-cut without splitting surrogate pairs", () => {
  const text = "😀".repeat(1500); // 3000 UTF-16 code units, no spaces
  const chunks = chunkText(text, { target: 301, overlap: 0 });
  assertInvariants(text, chunks, 301);
  for (const c of chunks) {
    assert.ok(!/^[\uDC00-\uDFFF]/.test(c.content), "does not start with a low surrogate");
    assert.ok(!/[\uD800-\uDBFF]$/.test(c.content), "does not end with a high surrogate");
  }
});

test("does not separate an Arabic letter from its diacritic on a hard cut", () => {
  const text = "كَتَبَ".repeat(400); // letters and harakat, no spaces
  const chunks = chunkText(text, { target: 101, overlap: 0 });
  assertInvariants(text, chunks, 101);
  for (const c of chunks) assert.ok(!/^\p{M}/u.test(c.content), "chunk does not start with a combining mark");
});

test("default options produce ~3000-character chunks", () => {
  const text = Array.from({ length: 400 }, (_, i) => sentenceEn(i)).join("");
  const chunks = chunkText(text);
  assertInvariants(text, chunks, 3000);
  assert.ok(chunks.slice(0, -1).every((c) => c.content.length > 1500));
});

test("a trailing whitespace tail does not create a nested chunk", () => {
  const text = `${"word ".repeat(300)}${" ".repeat(50)}`;
  const chunks = chunkText(text, { target: 500, overlap: 100 });
  assertInvariants(text, chunks, 500);
  assert.equal(chunks.at(-1)!.charEnd, text.trimEnd().length);
});
