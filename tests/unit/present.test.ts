import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeRestatements, numberSources, paragraphs } from "../../lib/evidence/present.ts";
import { excerpt } from "../../lib/retrieval/snippet.ts";
import type { CheckedClaim } from "../../lib/evidence/types.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const claim = (text: string, ids: string[], extra: Partial<CheckedClaim> = {}): CheckedClaim => ({
  text, kind: "fact", proposedKind: "fact", citations: ids.map((id) => ({ type: "version", id, ok: true })), ...extra,
});

test("restatements of one point merge, keep the fuller sentence and every citation", () => {
  const out = mergeRestatements([
    claim("تعمل مهندسة حلول ذكاء اصطناعي.", [A]),
    claim("تعمل مهندسة حلول ذكاء اصطناعي وأتمتة.", [B]),
    claim("درست علوم الحاسب.", [C]),
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].text, "تعمل مهندسة حلول ذكاء اصطناعي وأتمتة.");
  assert.deepEqual(out[0].citations.map((c) => c.id), [A, B]);
});

test("different kinds or verdicts never merge (a downgraded claim cannot hide in a fact)", () => {
  const out = mergeRestatements([
    claim("تعمل مهندسة حلول.", [A]),
    claim("تعمل مهندسة حلول.", [B], { kind: "uncertain", downgraded: "no_valid_citation" }),
    claim("تعمل مهندسة حلول.", [C], { support: "partial" }),
  ]);
  assert.equal(out.length, 3);
});

test("a valid check wins over a failed one for the same record", () => {
  const bad = claim("خبرة في التحليل", [A]);
  bad.citations[0] = { type: "version", id: A, ok: false, failure: "quote_mismatch" };
  const out = mergeRestatements([bad, claim("خبرة في التحليل", [A])]);
  assert.equal(out.length, 1);
  assert.equal(out[0].citations[0].ok, true);
});

test("sources are numbered once, in order of first citation", () => {
  const n = numberSources([claim("a", [B, A]), claim("b", [A, C])]);
  assert.deepEqual([...n.entries()], [[`version:${B}`, 1], [`version:${A}`, 2], [`version:${C}`, 3]]);
});

test("paragraphs hold up to three sentences; conflicts and abstentions stand alone", () => {
  const p = paragraphs([claim("1", []), claim("2", []), claim("3", []), claim("4", []), claim("c", [], { kind: "conflict" }), claim("5", [])]);
  assert.deepEqual(p.map((x) => x.map((c) => c.text)), [["1", "2", "3"], ["4"], ["c"], ["5"]]);
});

test("search excerpts show the words around the match, not the whole memory", () => {
  const long = "مقدمة طويلة جدا عن أشياء أخرى كثيرة لا علاقة لها بالسؤال المطروح هنا أبدا، ثم في منتصف النص خبرة في ذكاء الأعمال و Power BI لبناء لوحات المعلومات، ثم نص إضافي طويل يكمل الفكرة ويطيل الفقرة كثيرا حتى تتجاوز الحد المسموح للمقتطف.";
  const e = excerpt(long, "ذكاء الأعمال", 90);
  assert.ok(e.includes("ذكاء الأعمال"), e);
  assert.ok(e.startsWith("…") && e.length <= 92, e);
  assert.equal(excerpt("نص قصير", "أي شيء"), "نص قصير");
});
