import { test } from "node:test";
import assert from "node:assert/strict";
import { diffWords, sideOf, tokenize } from "../../lib/diff/text.ts";

test("tokenize keeps words, spaces and punctuation; Arabic words keep diacritics", () => {
  assert.deepEqual(tokenize("Hello, world"), ["Hello", ",", " ", "world"]);
  assert.deepEqual(tokenize("قاعدةُ البيانات"), ["قاعدةُ", " ", "البيانات"]);
  assert.deepEqual(tokenize(""), []);
});

test("identical texts produce a single equal op", () => {
  const d = diffWords("same text", "same text");
  assert.deepEqual(d.ops, [{ op: "equal", text: "same text" }]);
  assert.equal(d.stats.insertedWords + d.stats.deletedWords, 0);
});

test("English word replacement (J2: Firebase → Supabase)", () => {
  const d = diffWords("The stack is Firebase.", "The stack is Supabase.");
  assert.deepEqual(d.ops, [
    { op: "equal", text: "The stack is " },
    { op: "delete", text: "Firebase" },
    { op: "insert", text: "Supabase" },
    { op: "equal", text: "." },
  ]);
  assert.deepEqual(d.stats, { insertedWords: 1, deletedWords: 1, coarse: false });
});

test("Arabic word replacement", () => {
  const d = diffWords("نستخدم Firebase في مشروع التخرج", "نستخدم Supabase في مشروع التخرج");
  assert.deepEqual(d.ops, [
    { op: "equal", text: "نستخدم " },
    { op: "delete", text: "Firebase" },
    { op: "insert", text: "Supabase" },
    { op: "equal", text: " في مشروع التخرج" },
  ]);
});

test("Arabic insertion and deletion", () => {
  const ins = diffWords("الموعد في سبتمبر", "الموعد النهائي في سبتمبر");
  assert.deepEqual(ins.ops.filter((o) => o.op !== "equal"), [{ op: "insert", text: "النهائي " }]);
  const del = diffWords("الموعد النهائي في سبتمبر", "الموعد في سبتمبر");
  assert.deepEqual(del.ops.filter((o) => o.op !== "equal"), [{ op: "delete", text: "النهائي " }]);
  assert.equal(del.stats.deletedWords, 1);
});

test("adjacent replaced words read as one replacement (lone spaces absorbed)", () => {
  const d = diffWords("ship in March", "ship in late September");
  assert.deepEqual(d.ops, [
    { op: "equal", text: "ship in " },
    { op: "delete", text: "March" },
    { op: "insert", text: "late September" },
  ]);
});

test("empty sides: everything inserted or deleted", () => {
  assert.deepEqual(diffWords("", "new text").ops, [{ op: "insert", text: "new text" }]);
  assert.deepEqual(diffWords("old text", "").ops, [{ op: "delete", text: "old text" }]);
  assert.deepEqual(diffWords("", "").ops, []);
});

test("both sides are reconstructed exactly from the ops", () => {
  const pairs: [string, string][] = [
    ["a b c d e f", "a c d x f g"],
    ["قررتُ أن أعمل بشكل حر، لا في الرياض.", "قررتُ أن أقبل عرض الرياض، مؤقتاً."],
    ["line one\nline two\n", "line one\nline 2\nline three\n"],
    ["Mixed عربي and English", "Mixed English و عربي"],
  ];
  for (const [a, b] of pairs) {
    const { ops } = diffWords(a, b);
    assert.equal(sideOf(ops, "before"), a.normalize("NFC"));
    assert.equal(sideOf(ops, "after"), b.normalize("NFC"));
  }
});

test("NFC normalisation: composed and decomposed forms are equal", () => {
  const composed = "café";
  const decomposed = "café";
  assert.deepEqual(diffWords(composed, decomposed).ops, [{ op: "equal", text: "café" }]);
});

test("edit bound: beyond maxEdits the middle becomes one coarse replacement, sides still exact", () => {
  const a = "w1 w2 w3 w4 w5 w6 same";
  const b = "x1 x2 x3 x4 x5 x6 same";
  const d = diffWords(a, b, { maxEdits: 3 });
  assert.equal(d.stats.coarse, true);
  assert.equal(sideOf(d.ops, "before"), a);
  assert.equal(sideOf(d.ops, "after"), b);
  assert.deepEqual(d.ops.at(-1), { op: "equal", text: " same" });
});

test("minimality: a single inserted word in a long text is one insert", () => {
  const words = Array.from({ length: 400 }, (_, i) => `w${i}`);
  const after = [...words.slice(0, 200), "NEW", ...words.slice(200)];
  const d = diffWords(words.join(" "), after.join(" "));
  assert.deepEqual(d.ops.filter((o) => o.op !== "equal"), [{ op: "insert", text: "NEW " }]);
});

test("unrelated maximum-size texts stay bounded (coarse fallback)", () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join(" ");
  const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join(" ");
  const started = Date.now();
  const d = diffWords(a, b);
  assert.equal(d.stats.coarse, true);
  assert.equal(sideOf(d.ops, "after"), b);
  assert.ok(Date.now() - started < 5000, "bounded time");
});
