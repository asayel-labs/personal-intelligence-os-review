// Assistant reasoning, all pure, no AI: what a question asks for (mode), which knowledge
// answers it (intent, including Saudi colloquial forms), how estimates and recommendations are
// validated, how an answer is laid out, and how model Markdown is rendered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { questionMode } from "../../lib/assistant/mode.ts";
import { selfIntent } from "../../lib/retrieval/intent.ts";
import { applySupport, validateClaims } from "../../lib/evidence/validate.ts";
import { answerLayout } from "../../lib/evidence/present.ts";
import { blocks, inline } from "../../lib/evidence/markdown.ts";
import { answerClaimSchema, claimSchema, type CitedRecord, type Claim } from "../../lib/evidence/types.ts";
import { lexicalQuery } from "../../lib/retrieval/query.ts";

test("mode: the question's own request decides fact, estimate, analysis or advice", () => {
  const cases: [string, string][] = [
    ["أعطني نبذة عني", "lookup"],
    ["كم تتوقع عمري بناءً على مساري المهني؟", "estimate"],
    ["كم تتوقع عمري من سنوات خبرتي وتاريخ تخرجي؟", "estimate"],
    ["ما أبرز نقاط قوتي؟", "analysis"],
    ["ما المجال المهني الأقرب إلى شخصيتي؟", "analysis"],
    ["ما الأنماط المتكررة في قراراتي؟", "analysis"],
    ["ما العلاقة بين خبراتي السابقة ومشاريعي الحالية؟", "analysis"],
    ["ما المهارة التي تنصحني بتطويرها؟", "advice"],
    ["وش تنصحني أتعلم الحين؟", "advice"],
    ["وش الأفضل لي: الوظيفة أو العمل الحر؟", "advice"],
    ["متى تخرجت؟", "lookup"],
    ["تقدر تعطيني نبذة عني؟", "lookup"],
    ["How old do you think I am?", "estimate"],
    ["Estimate my age from my career", "estimate"],
    ["What should I learn next?", "advice"],
  ];
  for (const [q, m] of cases) assert.equal(questionMode(q), m, q);
});

test("intent: the eight test questions and their colloquial forms reach the knowledge that answers them", () => {
  const cases: [string, string][] = [
    ["أعطني نبذة عني", "profile"],
    ["كم تتوقع عمري بناءً على مساري المهني؟", "timeline"],
    ["ما أبرز نقاط قوتي؟", "strengths"],
    ["ما المجال المهني الأقرب إلى شخصيتي؟", "fit"],
    ["ما الأنماط المتكررة في قراراتي؟", "decisions"],
    ["ما العلاقة بين خبراتي السابقة ومشاريعي الحالية؟", "projects"],
    ["ما المهارة التي تنصحني بتطويرها؟", "growth"],
    ["مين أنا؟", "profile"],
    ["وش تعرف عني؟", "profile"],
    ["وين اشتغلت؟", "experience"],
    ["وش سويت من مشاريع؟", "projects"],
    ["what are my strengths", "strengths"],
  ];
  for (const [q, i] of cases) assert.equal(selfIntent(q)?.intent, i, q);
});

test("intent: several intents in one question pool their kinds; third parties never", () => {
  const plan = selfIntent("ما العلاقة بين خبراتي السابقة ومشاريعي الحالية؟")!;
  for (const k of ["project", "fact", "memory", "skill", "lesson"] as const) assert.ok(plan.kinds.includes(k), k);
  const age = selfIntent("كم تتوقع عمري بناءً على مساري المهني؟")!;
  assert.ok(age.stems.includes("تخرج") && age.stems.includes("خبر"), "timeline and experience stems both count");
  for (const q of ["ما أبرز نقاط قوتي؟", "ما المجال المهني الأقرب إلى شخصيتي؟", "ما الأنماط المتكررة في قراراتي؟", "ما المهارة التي تنصحني بتطويرها؟"]) {
    assert.ok(!selfIntent(q)!.kinds.includes("person"), q);
  }
});

test("intent: unknown facts and specific questions are not widened into a profile", () => {
  for (const q of ["ما اسم كلبي الأول؟", "ما قراري بشأن الانتقال؟", "من هي سارة؟", "مهارات التفاوض", "ما لون سيارتي؟"]) assert.equal(selfIntent(q), null, q);
  // A reasoning question about the asker that names no topic still reads the profile kinds…
  assert.equal(selfIntent("وش تشوف فيني؟", { selfFallback: true })?.intent, "profile");
  // …but only when the question asks for reasoning (the caller passes selfFallback for those modes).
  assert.equal(selfIntent("وش تشوف فيني؟"), null);
  assert.equal(selfIntent("ما رأيك في الطقس؟", { selfFallback: true }), null, "not about the asker");
});

test("lexical query: colloquial request words carry no topic", () => {
  assert.equal(lexicalQuery("وش تعرف عن ورشة الخزف؟").includes("وش"), false);
  assert.ok(lexicalQuery("وش تعرف عن ورشة الخزف؟").includes("الخزف"));
});

const ID = "00000000-0000-4000-8000-000000000001";
const records = new Map<string, CitedRecord>([[`version:${ID}`, { type: "version", id: ID, text: "تخرجت من الجامعة عام 2015 بدرجة البكالوريوس.", visibleAtAsOf: true, supersededNow: false }]]);
const cite = [{ type: "version" as const, id: ID }];

test("validation: an estimate needs cited grounds AND stated assumptions; advice needs cited grounds", () => {
  const [ok, noAssume, noCite, rec, recNoCite, inf] = validateClaims(
    [
      { kind: "estimate", text: "عمرك على الأرجح بين 32 و34 سنة.", citations: cite, assumptions: ["سن التخرج من البكالوريوس عادةً 22–23 سنة."] },
      { kind: "estimate", text: "عمرك نحو 33 سنة.", citations: cite, assumptions: [] },
      { kind: "estimate", text: "عمرك نحو 33 سنة.", citations: [], assumptions: ["افتراض"] },
      { kind: "recommendation", text: "طوّر مهارة العرض.", citations: cite },
      { kind: "recommendation", text: "طوّر مهارة العرض.", citations: [] },
      { kind: "inference", text: "استنتاج بلا مصدر.", citations: [] },
    ] as Claim[],
    records,
  );
  assert.equal(ok.kind, "estimate");
  assert.deepEqual([noAssume.kind, noAssume.downgraded], ["uncertain", "no_stated_assumption"]);
  assert.deepEqual([noCite.kind, noCite.downgraded], ["uncertain", "no_valid_citation"]);
  assert.equal(rec.kind, "recommendation");
  assert.deepEqual([recNoCite.kind, recNoCite.downgraded], ["uncertain", "no_valid_citation"]);
  assert.equal(inf.kind, "inference", "inference keeps its earlier rule (council and dream unchanged)");
  // Layer 2: grounds that do not hold demote an estimate or advice; a partial check does not.
  assert.equal(applySupport(ok, "does_not_support").kind, "uncertain");
  assert.equal(applySupport(rec, "partial").kind, "recommendation");
  // An estimate is never a fact, whatever the checks say.
  assert.notEqual(applySupport(ok, "supports").kind, "fact");
});

test("schemas: estimate and recommendation exist for the assistant only", () => {
  assert.ok(answerClaimSchema.safeParse({ kind: "estimate", text: "x", citations: [], assumptions: ["a"] }).success);
  assert.ok(!claimSchema.safeParse({ kind: "estimate", text: "x", citations: [] }).success, "council and dream keep the seven kinds");
  assert.ok(!answerClaimSchema.safeParse({ kind: "estimate", text: "x", citations: [], assumptions: ["a", "b", "c", "d"] }).success, "at most three assumptions");
});

test("layout: points grouped by kind, so each kind is named once", () => {
  const L = answerLayout([{ kind: "inference" }, { kind: "fact" }, { kind: "estimate" }, { kind: "recommendation" }, { kind: "inference" }]);
  assert.deepEqual(L.points, [4, 1, 2, 3], "the lead's kind continues first, then in order of first appearance");
  assert.deepEqual([...L.marked].sort(), [2, 3]);
});

test("layout: direct answer first, labels never repeated, missing last", () => {
  const L = answerLayout([
    { kind: "missing" },
    { kind: "inference" },
    { kind: "inference" },
    { kind: "fact" },
    { kind: "recommendation" },
    { kind: "conflict" },
  ]);
  assert.equal(L.lead, 1);
  assert.deepEqual(L.points, [2, 3, 4]);
  assert.deepEqual(L.conflicts, [5]);
  assert.deepEqual(L.missing, [0]);
  assert.deepEqual([...L.marked].sort(), [0, 4, 5], "same kind as the lead: no label; a plain fact: no label");
  const abstain = answerLayout([{ kind: "missing" }]);
  assert.equal(abstain.lead, null);
  assert.equal(abstain.marked.size, 0, "a lone abstention is not labelled twice");
});

test("markdown: bold and code styled, links reduced to words, lists recognised, stray marks hidden", () => {
  assert.deepEqual(inline("خبرتك في **تحليل البيانات** واضحة"), [
    { t: "text", v: "خبرتك في " },
    { t: "strong", v: "تحليل البيانات" },
    { t: "text", v: " واضحة" },
  ]);
  assert.deepEqual(inline("انظر [الملاحظة](https://x.y) و `SQL`"), [{ t: "text", v: "انظر الملاحظة و " }, { t: "code", v: "SQL" }]);
  assert.deepEqual(inline("نص ** مبتور"), [{ t: "text", v: "نص  مبتور" }]);
  assert.deepEqual(inline("3 * 4"), [{ t: "text", v: "3 * 4" }]);
  const b = blocks("## نقاط\n- الأولى\n- **الثانية**\n1. واحد\nختام");
  assert.deepEqual(b.map((x) => x.t), ["p", "list", "list", "p"]);
  assert.equal(b[1].t === "list" && b[1].items.length, 2);
  assert.equal(b[2].t === "list" && b[2].ordered, true);
});

// The support check judges a reasoned claim by its premises and its logic, not by finding the
// conclusion itself in the sources; demoted claims keep their assumptions in view; mode decides the model.
import { combineVerdict } from "../../lib/evidence/validate.ts";
import { assumptionLine } from "../../lib/evidence/present.ts";
import { ANSWER_PLAN } from "../../lib/assistant/mode.ts";

test("support: a fact is judged by its grounds only; reasoned claims also need the logic to follow", () => {
  assert.equal(combineVerdict("fact", "supports", false), "supports", "logic is not asked of a fact");
  assert.equal(combineVerdict("fact", "partial", true), "partial");
  assert.equal(combineVerdict("outdated", "does_not_support", true), "does_not_support");
  for (const k of ["inference", "estimate", "recommendation"]) {
    assert.equal(combineVerdict(k, "supports", true), "supports", `${k}: true premises + sound logic`);
    assert.equal(combineVerdict(k, "partial", true), "partial", `${k}: premises partly hold`);
    assert.equal(combineVerdict(k, "supports", false), "does_not_support", `${k}: premises hold but the conclusion does not follow`);
    assert.equal(combineVerdict(k, "does_not_support", true), "does_not_support", `${k}: premises do not hold`);
  }
  // An estimate whose conclusion is absent from the sources but follows from them stays an estimate.
  const est = validateClaims([{ kind: "estimate", text: "عمرك على الأرجح بين 32 و34 سنة.", citations: cite, assumptions: ["سن التخرج عادةً 22–23 سنة."] }] as Claim[], records)[0];
  assert.equal(applySupport(est, combineVerdict("estimate", "supports", true)).kind, "estimate");
  assert.equal(applySupport(est, combineVerdict("estimate", "supports", false)).kind, "uncertain");
});

test("assumptions: one plain line, lead-ins and trailing marks removed, empty means none", () => {
  assert.equal(assumptionLine(["أفترض أن التواريخ متصلة.", "أن العمل بدأ بعد التخرج."]), "أن التواريخ متصلة؛ أن العمل بدأ بعد التخرج.");
  assert.equal(assumptionLine(["بافتراض أنها تخرجت في سن 22"]), "أنها تخرجت في سن 22.");
  assert.equal(assumptionLine(["I assume that the dates are continuous.", "work began after graduation"]), "the dates are continuous; work began after graduation.");
  assert.equal(assumptionLine(["  ", ""]), null);
  assert.equal(assumptionLine(null), null);
});

test("plan: plain lookups go to the fast model, reasoning to the strong one, all at low effort", () => {
  assert.equal(ANSWER_PLAN.lookup.tier, "fast");
  for (const m of ["analysis", "estimate", "advice"] as const) assert.equal(ANSWER_PLAN[m].tier, "reasoning", m);
  for (const p of Object.values(ANSWER_PLAN)) {
    assert.equal(p.effort, "low");
    assert.ok(p.maxTokens <= 2500, "visible answer budget stays short");
  }
});

import { answerModelSchema, handleOf, resolveHandles } from "../../lib/assistant/schemas.ts";

test("handles: the model cites E1…En; code maps them to the pack's real references and drops the rest", () => {
  const V2 = "00000000-0000-4000-8000-000000000002";
  const refs = [{ type: "version" as const, id: ID }, { type: "chunk" as const, id: V2 }];
  assert.deepEqual([handleOf(0), handleOf(1)], ["E1", "E2"]);
  const parsed = answerModelSchema.parse({
    claims: [{ kind: "fact", text: "x", citations: [{ ref: "E1", quote: "تخرجت من الجامعة عام 2015" }, { ref: "E1", quote: "تخرجت من الجامعة عام 2015" }, { ref: "e2" }, { ref: "E9" }, { id: ID }], assumptions: null }],
  });
  const [c] = resolveHandles(parsed.claims, refs);
  assert.deepEqual(c.citations, [{ type: "version", id: ID, quote: "تخرجت من الجامعة عام 2015" }, { type: "chunk", id: V2 }], "duplicate dropped, case tolerated, unknown handle and raw id dropped");
  // The resolved claim goes through layer 1 unchanged: a fact with a verbatim quote of a visible record stays a fact.
  const [checked] = validateClaims([{ ...c, citations: [c.citations[0]] }] as Claim[], records);
  assert.equal(checked.kind, "fact");
});
