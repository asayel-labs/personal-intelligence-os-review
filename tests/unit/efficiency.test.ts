// Council light mode, focused evidence and Dream caches. Synthetic data only.
// The prompt-size test measures input characters of the prompts the code actually builds; it says
// nothing about answer quality (that needs an eval run, which spends paid calls).
import { test } from "node:test";
import assert from "node:assert/strict";
import { focusExcerpt, focusPack, questionTerms } from "../../lib/council/excerpt.ts";
import { estimateCall, nextAction, progress, type SessionLite, type TurnLite } from "../../lib/council/plan.ts";
import { assessmentPrompt, mapPrompt, reviewPrompt, synthesisPrompt, systemPrompt, type PackItem } from "../../lib/council/prompts.ts";
import { anonymizePeers } from "../../lib/council/anonymize.ts";
import {
  ADVISORS, DEFAULT_TOKEN_BUDGET, LIGHT_CALLS, LIGHT_EVIDENCE, LIGHT_TOKEN_BUDGET, STEP_CALL, advisorsFor, modeOf,
  type AdvisorRole, type Assessment, type DisagreementMap, type Review,
} from "../../lib/council/protocol.ts";
import { digestInput, initialStats, judgedPairs, pairKey, reusableDigest, versionPairKey, type DreamStats } from "../../lib/dream/plan.ts";

// ── Council: mode and seats ──────────────────────────────────────────────────

test("mode is carried by the exact light budget; full stays the default", () => {
  assert.equal(modeOf(DEFAULT_TOKEN_BUDGET), "full");
  assert.equal(modeOf(LIGHT_TOKEN_BUDGET), "light");
  assert.equal(modeOf(1_000), "full", "a small custom budget is not silently a light council");
  assert.deepEqual(advisorsFor("full", "أي سؤال"), [...ADVISORS]);
});

test("light council seats the critic plus the role the question leans towards (strategic on ties)", () => {
  assert.deepEqual(advisorsFor("light", "هل أقبل عرض الوظيفة في الرياض أم أستمر في العمل الحر؟"), ["strategic", "critical"]);
  assert.deepEqual(advisorsFor("light", "هل أنقل قاعدة البيانات من Firebase إلى Supabase وأعيد كتابة الكود؟"), ["technical", "critical"]);
  assert.deepEqual(advisorsFor("light", "Should I redesign the brand identity and content style?"), ["critical", "creative"]);
});

const lite = (over: Partial<SessionLite> = {}): SessionLite => ({
  status: "running", frame: "frame", tokensUsed: 0, tokenBudget: LIGHT_TOKEN_BUDGET,
  advisors: ["strategic", "critical"], crossReview: false, ...over,
});
let n = 0;
const turn = (step: number, advisor: TurnLite["advisor"]): TurnLite => ({ id: `t${n++}`, step, advisor, state: "ok", tokensIn: 10, tokensOut: 5 });

test("light planner: two assessments, no cross-review, then map and synthesis — four calls", () => {
  assert.deepEqual(nextAction(lite(), [], null), { kind: "assess", advisors: ["strategic", "critical"] });
  const s2 = [turn(2, "strategic"), turn(2, "critical")];
  assert.deepEqual(nextAction(lite(), s2, null), { kind: "map" });
  const s4 = [...s2, turn(4, "system")];
  assert.deepEqual(nextAction(lite(), s4, null), { kind: "synthesize" });
  assert.equal([...s4, turn(5, "chair")].length, LIGHT_CALLS);
  assert.deepEqual(nextAction(lite(), [...s4, turn(5, "chair")], null), { kind: "propose" });

  const steps = progress(lite(), s2, null);
  assert.deepEqual(steps.map((s) => s.step), [1, 2, 4, 5, 6], "cross-review is not shown as a step");
  assert.deepEqual(steps.find((s) => s.step === 2), { step: 2, state: "done", done: 2, total: 2 });
  // Sessions without the new fields behave exactly as before (full council).
  assert.deepEqual(nextAction({ status: "running", frame: "f", tokensUsed: 0, tokenBudget: DEFAULT_TOKEN_BUDGET }, [], null), {
    kind: "assess", advisors: [...ADVISORS],
  });
});

// ── Focused evidence ─────────────────────────────────────────────────────────

const filler = (k: number) => Array.from({ length: k }, (_, i) => `جملة عامة رقم ${i} عن أمور أخرى لا علاقة لها بالسؤال.`).join(" ");

test("the excerpt is a verbatim, bounded window around the question's terms", () => {
  const text = `${filler(30)} قررت قبول عرض الرياض بعد التخرج لأن الراتب أعلى. ${filler(30)}`;
  const q = "هل أقبل عرض الرياض؟";
  assert.ok(questionTerms(q).includes("رياض"), "the article is dropped from terms");
  const ex = focusExcerpt(text, q, 300);
  assert.ok(ex.length <= 300);
  assert.ok(text.includes(ex), "verbatim substring: quotes from it still verify");
  assert.match(ex, /عرض الرياض/);
  assert.equal(focusExcerpt("نص قصير", q, 300), "نص قصير");
  const none = focusExcerpt(text, "سؤال بلا كلمات مشتركة إطلاقًا zzz", 200);
  assert.ok(text.startsWith(none), "no match: the beginning, as before");
});

// ── Deterministic prompt sizes: full vs light (input characters) ─────────────

const V = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const QUESTION = "هل أقبل عرض الوظيفة في الرياض أم أستمر في العمل الحر حتى التخرج؟";
const fullPack: PackItem[] = Array.from({ length: 8 }, (_, i) => ({
  ref: { type: "version", id: V(i) },
  title: `ذاكرة ${i}`,
  text: `${filler(10)} عرض الوظيفة في الرياض والعمل الحر ${i}. ${filler(20)}`,
}));
const long = (k: number) => "ن".repeat(k);
const assessmentOf = (): Assessment => ({
  position: long(600),
  arguments: [0, 1, 2].map(() => ({ text: long(600), citations: [{ type: "version" as const, id: V(0), quote: "عرض الوظيفة" }] })),
  key_assumption: long(400),
  would_change_mind: long(400),
});
const reviewOf = (): Review => ({
  strongest_opposing: { peer: "A", argument: long(600) },
  response: "rebut",
  reasoning: long(800),
  citations: [],
  updated_position: long(400),
});
const mapOf = (): DisagreementMap => ({ agreements: [long(300)], disagreements: [{ point: long(300), positions: long(500) }], unresolved_assumptions: [long(300)], missing_information: [long(300)] });

function sizes(seated: AdvisorRole[], pack: PackItem[], crossReview: boolean) {
  const frame = `السؤال: ${QUESTION}`;
  const calls: { chars: number; step: 2 | 3 | 4 | 5 }[] = [];
  const add = (step: 2 | 3 | 4 | 5, prompt: string) => calls.push({ step, chars: systemPrompt(step).length + prompt.length });
  for (const advisor of seated) add(2, assessmentPrompt({ frame, pack, today: "2026-12-23", nonce: "n", advisor }));
  const named = seated.map((advisor) => ({ advisor, assessment: assessmentOf() }));
  const reviews = crossReview ? seated.map((advisor) => ({ advisor, review: reviewOf(), opposing: null })) : [];
  if (crossReview) {
    const peers = seated.map((advisor, i) => ({ advisor, turnId: `t${i}`, content: assessmentOf() }));
    for (const advisor of seated) add(3, reviewPrompt({ frame, pack, today: "2026-12-23", nonce: "n", advisor, own: assessmentOf(), peers: anonymizePeers(advisor, peers, "s") }));
  }
  add(4, mapPrompt({ frame, nonce: "n", assessments: named, reviews }));
  add(5, synthesisPrompt({ frame, pack, today: "2026-12-23", nonce: "n", assessments: named, reviews, map: mapOf() }));
  const chars = calls.reduce((s, c) => s + c.chars, 0);
  const worst = calls.reduce((s, c) => s + estimateCall(0, c.chars, STEP_CALL[c.step].maxTokens), 0);
  return { calls: calls.length, chars, worst };
}

test("light council sends fewer calls and fewer input characters, and fits its budget (measured, not a quality claim)", () => {
  const full = sizes([...ADVISORS], fullPack, true);
  const lightPack = focusPack(fullPack, QUESTION, LIGHT_EVIDENCE);
  const light = sizes(advisorsFor("light", QUESTION), lightPack, false);
  console.log(`council input chars — full: ${full.calls} calls, ${full.chars} chars; light: ${light.calls} calls, ${light.chars} chars (${Math.round((100 * light.chars) / full.chars)}%)`);
  console.log(`council worst-case estimate (chars/2 + output caps) — full: ${full.worst}; light: ${light.worst}`);
  assert.equal(full.calls, 10);
  assert.equal(light.calls, LIGHT_CALLS);
  assert.ok(light.chars < full.chars * 0.4);
  assert.ok(light.worst <= LIGHT_TOKEN_BUDGET, "a light session never refuses a step for budget with these sizes");
  assert.ok(lightPack.length === LIGHT_EVIDENCE.items && lightPack.every((p, i) => fullPack[i].text.includes(p.text)));
});

// ── Dream caches ─────────────────────────────────────────────────────────────

const run = (steps: DreamStats["steps"]): DreamStats => ({ ...initialStats(), steps });

test("a pair judged with the same versions is not offered again; a new version reopens it", () => {
  const version = new Map([["m1", "v1"], ["m2", "v2"], ["m3", "v3"]]);
  const prior = [run({ duplicates: { status: "done", calls: 1, tokens: 10, judged: [versionPairKey("v2", "v1")] } })];
  assert.deepEqual([...judgedPairs(prior, "duplicates", "merge", version)], [pairKey("merge", "m1", "m2")]);
  assert.equal(judgedPairs(prior, "relationships", "link", version).size, 0, "steps are kept apart");
  version.set("m2", "v2b");
  assert.equal(judgedPairs(prior, "duplicates", "merge", version).size, 0, "edited memory → judged again");
});

test("an identical digest input reuses the earlier digest; any change does not", () => {
  assert.equal(digestInput(["b", "a"]), digestInput(["a", "b"]));
  const prior = [run({ discoveries: { status: "done", calls: 1, tokens: 900, digest_key: "k1", message_id: "msg-1", claims: 3 } })];
  assert.equal(reusableDigest(prior, "k1")?.message_id, "msg-1");
  assert.equal(reusableDigest(prior, "k2"), null);
  assert.equal(reusableDigest([run({ discoveries: { status: "failed", calls: 1, tokens: 0, digest_key: "k1" } })], "k1"), null);
});
