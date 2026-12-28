// Council v6, Dream v4 and the assistant's filler rules: the parts that code decides. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addsNothing, pickDirect, replacedSources, DIRECT_MAX, type DirectCandidate } from "../../lib/council/direct.ts";
import { systemPrompt } from "../../lib/council/prompts.ts";
import { EVIDENCE_MAX_ITEMS, LIGHT_EVIDENCE } from "../../lib/council/protocol.ts";
import { digestSystem, groundDigest, keepVerdict } from "../../lib/dream/prompts.ts";
import { trimAbstention } from "../../lib/assistant/schemas.ts";
import { questionMode } from "../../lib/assistant/mode.ts";
import type { CheckedClaim } from "../../lib/evidence/types.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const k = (n: number, kind: string, title: string, content: string): DirectCandidate => ({ version_id: id(n), kind, title, content });
const KNOWN = [
  k(1, "project", "تطبيق المخبز (مكتمل)", "سُلّمت النسخة الأولى واعتذرت عن المرحلة الثانية بسبب التسليم."),
  k(2, "decision", "قرار: لا مشاريع عمل حر جديدة في ديسمبر", "لا أقبل مشاريع عمل حر جديدة في ديسمبر لأتفرغ للتسليم."),
  k(3, "fact", "المخبز يريد المرحلة الثانية في ديسمبر", "طلب المخبز بدء المرحلة الثانية في ديسمبر."),
  k(4, "goal", "موعد تسليم مشروع التخرج", "التسليم النهائي لمشروع التخرج في 8 ديسمبر."),
  k(5, "skill", "Next.js", "أبني به واجهات منذ سنتين."),
  k(6, "person", "منى", "مديرة المشاريع في الاستوديو."),
  k(7, "plan", "الموقع الشخصي", "الإطلاق في ديسمبر."),
  k(8, "belief", "الصحة أولًا", "النوم قبل العمل."),
];
const Q = "هل أقبل المرحلة الثانية من تطبيق المخبز في ديسمبر، مع أني قررت ألا أقبل مشاريع عمل حر جديدة في ديسمبر، وتسليم مشروع التخرج في 8 ديسمبر؟";

test("direct evidence: the decision, refusal, request and deadline the question names all enter the pack", () => {
  assert.deepEqual(new Set(pickDirect(KNOWN, Q).map((r) => r.id)), new Set([1, 2, 3, 4].map(id)));
  assert.ok(pickDirect(KNOWN, Q, 2).length === 2 && DIRECT_MAX < EVIDENCE_MAX_ITEMS, "bounded, room left for search and goals");
});

test("direct evidence: one shared common word, or no knowledge, brings in nothing", () => {
  assert.deepEqual(pickDirect(KNOWN, "هل أشتري سيارة جديدة؟"), []);
  assert.deepEqual(pickDirect([], Q), []);
  assert.deepEqual(pickDirect(KNOWN, "؟"), []);
});

test("an excerpt is dropped only when the record already says it; a correction always stays", () => {
  assert.ok(addsNothing("نرغب في بدء المرحلة الثانية من التطبيق (برنامج الولاء) في ديسمبر.", "المخبز يريد المرحلة الثانية في ديسمبر طلب المخبز بدء المرحلة الثانية (برنامج الولاء) في ديسمبر."));
  assert.ok(!addsNothing("تذكير: آخر موعد لتسليم مشاريع التخرج هو 8 ديسمبر 2026، وليس 15 ديسمبر.", "موعد تسليم مشروع التخرج: 8 ديسمبر التسليم النهائي لمشروع التخرج في 8 ديسمبر 2026."));
  assert.ok(!addsNothing("", "نص"));
});

test("a source behind a replaced version is set aside; one that backs a current version stays", () => {
  const v = [{ id: "v1", source_id: "old" }, { id: "v2", source_id: "new" }, { id: "w1", source_id: "both" }, { id: "w2", source_id: "both" }, { id: "x", source_id: null }];
  assert.deepEqual([...replacedSources(v, new Set(["v2", "w2"]))], ["old"]);
  assert.equal(replacedSources([], new Set()).size, 0);
});

test("the page keeps what the support check lowered", () => {
  const as = (kind: "fact" | "inference" | "outdated") => ({ ...claim(kind, "أ", "unchecked"), proposedKind: kind });
  assert.equal(keepVerdict(as("fact"), { kind: "inference", support: "partial" }).kind, "inference");
  const low = keepVerdict(as("inference"), { kind: "uncertain", support: "partial" });
  assert.deepEqual([low.kind, low.support], ["uncertain", "partial"]);
  assert.equal(keepVerdict(as("outdated"), { kind: "uncertain", support: "partial" }).kind, "outdated");
  assert.equal(keepVerdict(as("fact"), { kind: "fact", support: "unchecked" }).kind, "fact");
});

test("light council reads every item the page lists as read", () => {
  assert.equal(LIGHT_EVIDENCE.items, EVIDENCE_MAX_ITEMS);
});

test("prompts: council and Dream address her in the feminine and forbid invented reasons", () => {
  for (const s of [systemPrompt(2), systemPrompt(3), systemPrompt(4), systemPrompt(5), digestSystem("ar")]) assert.match(s, /feminine second person/);
  for (const s of [systemPrompt(2), systemPrompt(5), digestSystem("ar")]) assert.match(s, /stated only when a text says so/);
});

const claim = (kind: CheckedClaim["kind"], text: string, support?: CheckedClaim["support"], cited = true): CheckedClaim => ({
  kind, proposedKind: kind, text, support, citations: cited ? [{ type: "version", id: id(1), ok: true }] : [],
});

test("digest: an unsupported relation is removed; a partly supported or uncited inference is only a possibility", () => {
  const out = groundDigest([
    claim("fact", "حقيقة", "supports"), claim("inference", "علاقة مختلقة", "does_not_support"), claim("inference", "جزئي", "partial"),
    claim("inference", "بلا مصدر", "unchecked", false), claim("inference", "متين", "supports"), claim("missing", "ناقص", undefined, false),
  ]);
  assert.deepEqual(out.map((c) => [c.text, c.kind]), [["حقيقة", "fact"], ["جزئي", "uncertain"], ["بلا مصدر", "uncertain"], ["متين", "inference"], ["ناقص", "missing"]]);
});

test("digest: never empty, never upgraded, unchanged when the check did not run", () => {
  assert.deepEqual(groundDigest([claim("inference", "أ", "does_not_support")]).map((c) => c.kind), ["uncertain"]);
  const unchecked = [claim("fact", "أ", "unchecked"), claim("inference", "ب", "unchecked")];
  assert.deepEqual(groundDigest(unchecked), unchecked);
  const loweredFact = { ...claim("inference", "ج", "partial"), proposedKind: "fact" as const };
  assert.equal(groundDigest([loweredFact])[0].kind, "inference", "a fact is lowered one step, not two");
});

test("assistant: an answer that only says 'not recorded' is one sentence; any other answer is untouched", () => {
  const m = (text: string) => ({ kind: "missing", text });
  assert.deepEqual(trimAbstention([m("لا يوجد رأي مسجّل لدى د. حصة عن العود. ملاحظاتك تركّز على المشروع."), m("آخر")]), [m("لا يوجد رأي مسجّل لدى د. حصة عن العود.")]);
  const mixed = [{ kind: "inference", text: "أ. ب." }, m("ج. د.")];
  assert.equal(trimAbstention(mixed), mixed);
  assert.deepEqual(trimAbstention([]), []);
});

test("assistant: fit and meaning questions are analysis; a plain lookup stays one", () => {
  assert.equal(questionMode("هل ينسجم قرار الاستمرار في العمل الحر مع هدفي في دخل شهري ثابت؟"), "analysis");
  assert.equal(questionMode("كيف تغيّر مساري هذه السنة، وما الذي يعنيه ذلك لقراراتي؟"), "analysis");
  assert.equal(questionMode("كم سعر الساعة مع الاستوديو؟"), "lookup");
});
