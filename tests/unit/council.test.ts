import { test } from "node:test";
import assert from "node:assert/strict";
import { anonymizePeers, seededShuffle, type Peer } from "../../lib/council/anonymize.ts";
import { callsNeeded, estimateCall, fitsBudget, haltReason, nextAction, progress, resumable, settle, type SessionLite, type TurnLite } from "../../lib/council/plan.ts";
import { assessmentPrompt, buildFrame, evidencePack, mapPrompt, reviewPrompt, systemPrompt, type PackItem } from "../../lib/council/prompts.ts";
import {
  ADVISORS, MAX_CALLS, PLANNED_CALLS, assessmentSchema, reviewSchema, synthesisSchema, turnState, type AdvisorRole, type Assessment,
} from "../../lib/council/protocol.ts";

const V1 = "11111111-1111-4111-8111-111111111111";
const C1 = "33333333-3333-4333-8333-333333333333";

const assessment = (tag: string): Assessment => ({
  position: `POSITION-${tag}`,
  arguments: [{ text: `ARGUMENT-${tag}`, citations: [{ type: "version", id: V1, quote: "Riyadh offer" }] }],
  key_assumption: `ASSUMPTION-${tag}`,
  would_change_mind: `CHANGE-${tag}`,
});
const peers: Peer<Assessment>[] = ADVISORS.map((advisor, i) => ({ advisor, turnId: `turn-${i}`, content: assessment(`SEAT${i}`) }));
const pack: PackItem[] = [
  { ref: { type: "version", id: V1 }, title: "Riyadh offer", text: "Riyadh offer\nThe offer arrived on 3 November." },
  { ref: { type: "chunk", id: C1 }, title: "Freelance ledger", text: "Three clients renewed this quarter." },
];

// ── Seeded shuffle & anonymization ───────────────────────────────────────────

test("seeded shuffle is a deterministic permutation", () => {
  const xs = [1, 2, 3, 4, 5, 6, 7, 8];
  const a = seededShuffle(xs, "session-1");
  assert.deepEqual(a, seededShuffle(xs, "session-1"), "same seed → same order (resumable, inspectable)");
  assert.deepEqual([...a].sort(), xs, "a permutation: nothing lost or duplicated");
  assert.deepEqual(xs, [1, 2, 3, 4, 5, 6, 7, 8], "input is not mutated");
  const orders = new Set(["s1", "s2", "s3", "s4", "s5", "s6"].map((s) => seededShuffle(xs, s).join(",")));
  assert.ok(orders.size > 1, "different seeds give different orders");
});

test("a reviewer sees exactly the three others, relabelled A/B/C, without roles", () => {
  for (const reviewer of ADVISORS) {
    const out = anonymizePeers(reviewer, peers, "sess");
    assert.deepEqual(out.map((p) => p.label), ["A", "B", "C"]);
    assert.equal(out.length, 3);
    assert.ok(!out.some((p) => p.content.position === `POSITION-SEAT${ADVISORS.indexOf(reviewer)}`), "never its own assessment");
    for (const p of out) assert.ok(!("advisor" in p), "the role is dropped from what prompt builders receive");
    assert.deepEqual(out, anonymizePeers(reviewer, peers, "sess"), "deterministic per session and reviewer");
  }
});

test("shuffle order differs between reviewers or sessions (labels do not reveal authors)", () => {
  const orders = new Set<string>();
  for (const seed of ["s-a", "s-b", "s-c", "s-d"]) {
    for (const r of ADVISORS) orders.add(anonymizePeers(r, peers, seed).map((p) => p.turnId).join(","));
  }
  assert.ok(orders.size > 4, "labels are not a fixed mapping to advisors");
});

test("anonymization refuses an incomplete peer set", () => {
  assert.throws(() => anonymizePeers("strategic", peers.slice(0, 3), "s"));
});

// ── independent assessments ───────────────────────────────────────

test("an assessment prompt carries only the frame and the evidence pack", () => {
  const prompt = assessmentPrompt({ frame: "Take the Riyadh offer?", pack, today: "2026-12-23", nonce: "n0nce", advisor: "creative" });
  assert.match(prompt, /Take the Riyadh offer\?/);
  assert.match(prompt, new RegExp(`version:${V1}`));
  assert.match(prompt, new RegExp(`chunk:${C1}`));
  for (const p of peers) {
    assert.ok(!prompt.includes(p.content.position), "no other advisor's position");
    assert.ok(!prompt.includes(p.content.arguments[0].text), "no other advisor's arguments");
  }
  // Structural: the builder declares one parameter (frame, pack, nonce, own lens) and has no slot for peer text.
  assert.equal(assessmentPrompt.length, 1);
});

test("a review prompt shows peers anonymously, never by role", () => {
  const anon = anonymizePeers("critical", peers, "sess");
  const prompt = reviewPrompt({ frame: "Q", pack, today: "2026-12-23", nonce: "n0nce", advisor: "critical", own: peers[2].content, peers: anon });
  // Only the reviewer's own lens is named; no peer is identified by role.
  for (const role of ADVISORS.filter((r) => r !== "critical")) assert.ok(!prompt.toLowerCase().includes(role), `role "${role}" absent from the review prompt`);
  assert.match(prompt, /Peer A:/);
  for (const p of anon) assert.ok(prompt.includes(p.content.position));
});

test("advisor text and evidence are wrapped as untrusted data", () => {
  const prompt = mapPrompt({
    frame: "Q", nonce: "n0nce",
    assessments: [{ advisor: "strategic", assessment: assessment("S") }],
    reviews: [],
  });
  assert.match(prompt, /<untrusted_advisor_n0nce>/);
  assert.match(evidencePack(pack, "n0nce"), /<untrusted_evidence_n0nce>/);
  assert.match(evidencePack([], "n0nce"), /empty/);
  assert.match(systemPrompt(2), /Never state numeric confidence/);
  assert.match(systemPrompt(5), /Add NO new arguments/);
});

test("steps 2–3: one system prompt for every advisor and a shared frame + pack prefix (prompt caching)", () => {
  assert.equal(systemPrompt(2).includes("STRATEGIC") || systemPrompt(2).includes("CRITICAL"), false);
  const a = assessmentPrompt({ frame: "Q", pack, today: "2026-12-23", nonce: "n0nce", advisor: "strategic" });
  const b = assessmentPrompt({ frame: "Q", pack, today: "2026-12-23", nonce: "n0nce", advisor: "critical" });
  const shared = `${evidencePack(pack, "n0nce")}`;
  assert.ok(a.includes(shared) && b.includes(shared));
  assert.ok(a.indexOf("Your lens") > a.indexOf(shared) && b.indexOf("Your lens") > b.indexOf(shared), "the lens comes after the pack");
  assert.match(a, /STRATEGIC/);
  assert.match(b, /CRITICAL/);
});

test("peer citations are shown by short pack label; the recorder sees none", () => {
  const cited = { ...assessment("S"), arguments: [{ text: "arg", citations: [{ type: "version" as const, id: V1 }] }] };
  const anon = anonymizePeers("critical", peers.map((p, i) => (i === 0 ? { ...p, content: cited } : p)), "sess");
  const review = reviewPrompt({ frame: "Q", pack, today: "2026-12-23", nonce: "n0nce", advisor: "critical", own: peers[2].content, peers: anon });
  assert.match(review, /\[cites: E1\]/);
  assert.match(evidencePack(pack, "n0nce"), new RegExp(`item E1 = version:${V1}`));
  const map = mapPrompt({ frame: "Q", nonce: "n0nce", assessments: [{ advisor: "strategic", assessment: cited }], reviews: [] });
  assert.ok(!map.includes("[cites:"));
});

test("the frame is deterministic and keeps the question verbatim", () => {
  const f = buildFrame("Q: {question} / {count} items / {date}", "  Take   the offer? ", 3, "1 Dec 2026");
  assert.equal(f, "Q: Take the offer? / 3 items / 1 Dec 2026");
});

// ── Planner: resumable, never repeats stored work ────────────────────────────

const session = (over: Partial<SessionLite> = {}): SessionLite => ({ status: "running", frame: "frame", tokensUsed: 0, tokenBudget: 160_000, ...over });
let n = 0;
const turn = (step: number, advisor: TurnLite["advisor"], state: TurnLite["state"] = "ok"): TurnLite => ({ id: `t${n++}`, step, advisor, state, tokensIn: 100, tokensOut: 50 });
const stepTurns = (step: number, advisors: readonly AdvisorRole[]) => advisors.map((a) => turn(step, a));

test("planner walks the six steps in order", () => {
  assert.deepEqual(nextAction(session({ frame: null, status: "draft" }), [], null), { kind: "frame" });
  assert.deepEqual(nextAction(session(), [], null), { kind: "assess", advisors: [...ADVISORS] });
  const s2 = stepTurns(2, ADVISORS);
  assert.deepEqual(nextAction(session(), s2, null), { kind: "review", advisors: [...ADVISORS] });
  const s3 = [...s2, ...stepTurns(3, ADVISORS)];
  assert.deepEqual(nextAction(session(), s3, null), { kind: "map" });
  const s4 = [...s3, turn(4, "system")];
  assert.deepEqual(nextAction(session(), s4, null), { kind: "synthesize" });
  const s5 = [...s4, turn(5, "chair")];
  assert.deepEqual(nextAction(session(), s5, null), { kind: "propose" });
  assert.deepEqual(nextAction(session({ status: "awaiting_decision" }), s5, { status: "pending", redacted: false }), { kind: "decide" });
  assert.deepEqual(nextAction(session({ status: "awaiting_decision" }), s5, { status: "approved", redacted: false }), { kind: "finalize" });
  assert.deepEqual(nextAction(session({ status: "decided" }), s5, { status: "approved", redacted: false }), { kind: "done" });
  assert.equal(s5.length, MAX_CALLS, "a complete session uses exactly ten calls");
});

test("planner resumes a partial step with only the missing advisors", () => {
  const partial = stepTurns(2, ["technical", "creative"]);
  assert.deepEqual(nextAction(session(), partial, null), { kind: "assess", advisors: ["strategic", "critical"] });
  const reviews = [...stepTurns(2, ADVISORS), turn(3, "critical")];
  assert.deepEqual(nextAction(session(), reviews, null), { kind: "review", advisors: ["strategic", "technical", "creative"] });
});

test("planner halts on failed or redacted turns, and on the call bound", () => {
  // The runner sets a session to aborted as soon as a call fails; only the owner's resume sets it running again.
  assert.deepEqual(nextAction(session({ status: "aborted" }), [turn(2, "strategic", "failed")], null), { kind: "halt", reason: "failed" });
  assert.deepEqual(nextAction(session(), [turn(2, "strategic", "redacted")], null), { kind: "halt", reason: "redacted" });
  assert.deepEqual(nextAction(session(), stepTurns(2, ADVISORS), { status: "rejected", redacted: true }), { kind: "halt", reason: "redacted" });
  // Ten stored turns that do not complete the protocol (e.g. written outside the runner): no 11th call.
  const ten = [...stepTurns(2, ADVISORS), ...stepTurns(2, ADVISORS), turn(3, "strategic"), turn(3, "technical")];
  assert.deepEqual(nextAction(session(), ten, null), { kind: "halt", reason: "calls" });
  assert.deepEqual(nextAction(session({ status: "aborted" }), stepTurns(2, ADVISORS), null), { kind: "halt", reason: "budget" });
  assert.equal(haltReason([turn(2, "critical", "failed")], null), "failed");
});

test("resume from the last good step: once per step, inside the call bound", () => {
  const framed = { frame: "f" } as const;
  // Light session (2 advisors, no review): the chair failed after 3 good calls → 4 used, 1 more fits.
  const light = session({ ...framed, status: "aborted", advisors: ["strategic", "critical"], crossReview: false });
  const lightTurns = [...stepTurns(2, ["strategic", "critical"]), turn(4, "system"), turn(5, "chair", "failed")];
  assert.equal(resumable(light, lightTurns, null), true);
  assert.deepEqual(nextAction({ ...light, status: "running" }, lightTurns, null), { kind: "synthesize" }, "only the failed step runs again");
  assert.deepEqual(nextAction(light, lightTurns, null), { kind: "halt", reason: "failed" }, "not before the owner resumes");
  // The same step failing twice stays stopped.
  const twice = [...lightTurns, turn(5, "chair", "failed")];
  assert.equal(resumable(light, twice, null), false);
  assert.deepEqual(nextAction({ ...light, status: "running" }, twice, null), { kind: "halt", reason: "failed" });
  // Full session whose chair failed on the 10th call: resuming would be an 11th call → not resumable.
  const full = session({ ...framed, status: "aborted" });
  const fullTurns = [...stepTurns(2, ADVISORS), ...stepTurns(3, ADVISORS), turn(4, "system"), turn(5, "chair", "failed")];
  assert.equal(fullTurns.length, MAX_CALLS);
  assert.equal(resumable(full, fullTurns, null), false);
  assert.deepEqual(nextAction({ ...full, status: "running" }, fullTurns, null), { kind: "halt", reason: "calls" });
  // Full session whose first assessment failed: retrying it fits now (5 calls) but the whole plan would
  // need 11 — resuming would spend calls on a session that must stop at the bound, so it is refused.
  const early = [turn(2, "strategic", "failed"), ...stepTurns(2, ["technical", "critical", "creative"])];
  assert.equal(nextAction({ ...full, status: "running" }, early, null).kind, "assess", "the next step alone would fit");
  assert.equal(resumable(full, early, null), false);
  // Stopped for budget or redaction: not a resume case.
  assert.equal(resumable(session({ ...framed, status: "aborted" }), stepTurns(2, ADVISORS), null), false);
  assert.equal(resumable(light, [...lightTurns.slice(0, 3), turn(5, "chair", "redacted")], null), false);
});

test("planned calls per step add up to the bound", () => {
  assert.equal(Object.values(PLANNED_CALLS).reduce((a, b) => a + b, 0), MAX_CALLS);
  assert.equal(callsNeeded({ kind: "assess", advisors: ["strategic", "critical"] }), 2);
  assert.equal(callsNeeded({ kind: "propose" }), 0);
});

// ── Budget accounting ────────────────────────────────────────────────────────

test("budget: conservative estimate, refusal before overrun, clamped settlement", () => {
  assert.equal(estimateCall(1000, 3000, 1500), 2000 + 1500);
  assert.equal(fitsBudget(150_000, 160_000, 10_000), true);
  assert.equal(fitsBudget(150_001, 160_000, 10_000), false);
  assert.deepEqual(settle(100, 1000, 400), { used: 500, exceeded: false });
  assert.deepEqual(settle(900, 1000, 400), { used: 1000, exceeded: true }, "stored value never exceeds the budget");
  assert.deepEqual(settle(100, 1000, -50), { used: 100, exceeded: false }, "negative deltas are ignored");
});

test("progress marks done, active and halted steps", () => {
  const p = progress(session(), stepTurns(2, ["strategic"]), null);
  assert.deepEqual(p.map((s) => s.state), ["done", "active", "pending", "pending", "pending", "pending"]);
  assert.equal(p[1].done, 1);
  assert.equal(p[1].total, 4);
  const h = progress(session({ status: "aborted" }), [...stepTurns(2, ["strategic"]), turn(2, "critical", "failed")], null);
  assert.equal(h[1].state, "halted");
});

// ── Output schemas and stored turn states ────────────────────────────────────

test("step schemas bound the model's output", () => {
  assert.ok(assessmentSchema.safeParse(assessment("X")).success);
  const four = { ...assessment("X"), arguments: Array(4).fill(assessment("X").arguments[0]) };
  assert.ok(!assessmentSchema.safeParse(four).success, "at most three arguments");
  const review = { strongest_opposing: { peer: "D", argument: "a" }, response: "rebut", reasoning: "r", citations: [], updated_position: "p" };
  assert.ok(!reviewSchema.safeParse(review).success, "peer label must be A, B or C");
  assert.ok(reviewSchema.safeParse({ ...review, strongest_opposing: { peer: "B", argument: "a" } }).success);
  const synth = { recommendation: "r", claims: [], what_would_change: ["x"], decision: { title: "t", statement: "s" } };
  assert.ok(!synthesisSchema.safeParse(synth).success, "the chair must make at least one claim");
});

test("turn states: ok, failed, redacted", () => {
  assert.equal(turnState({ v: 1, status: "ok", inputs: {}, output: {} }), "ok");
  assert.equal(turnState({ v: 1, status: "failed", inputs: {}, failure: "timeout" }), "failed");
  assert.equal(turnState({ redacted: true }), "redacted");
  assert.equal(turnState(null), "failed");
});

test("a resumed step that succeeded no longer stops the session (it moves on to the decision)", () => {
  const light = session({ frame: "f", advisors: ["strategic", "critical"], crossReview: false });
  const turns = [...stepTurns(2, ["strategic", "critical"]), turn(4, "system"), turn(5, "chair", "failed"), turn(5, "chair")];
  const pending = { status: "pending" as const, redacted: false };
  // After the retry the runner proposes the decision and the session waits for the owner.
  assert.deepEqual(nextAction({ ...light, status: "awaiting_decision" }, turns, pending), { kind: "decide" });
  assert.deepEqual(nextAction({ ...light, status: "running" }, turns, null), { kind: "propose" });
  assert.ok(progress({ ...light, status: "awaiting_decision" }, turns, pending).every((s) => s.state !== "halted"), "no step reads as stopped");
  // Stopped later for another reason, the old (recovered) failure is not the reason given.
  assert.equal(haltReason(turns, null), "budget");
});
