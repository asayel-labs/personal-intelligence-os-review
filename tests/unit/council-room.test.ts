import { test } from "node:test";
import assert from "node:assert/strict";
import { roomOf, type ReviewLite } from "../../lib/council/room.ts";
import type { SessionLite, TurnLite } from "../../lib/council/plan.ts";
import type { AdvisorRole, TurnAdvisor } from "../../lib/council/protocol.ts";

let n = 0;
const turn = (step: number, advisor: TurnAdvisor, state: TurnLite["state"] = "ok"): TurnLite => ({ id: `t${n++}`, step, advisor, state, tokensIn: 10, tokensOut: 10 });
const full = (o: Partial<SessionLite> = {}): SessionLite => ({ status: "running", frame: "F", tokensUsed: 0, tokenBudget: 160_000, crossReview: true, ...o });
const light = (o: Partial<SessionLite> = {}): SessionLite => full({ tokenBudget: 40_000, crossReview: false, advisors: ["strategic", "critical"], ...o });
const none = { evidence: 3, reviews: [] as ReviewLite[], map: null, decided: null };
const seat = (r: ReturnType<typeof roomOf>, role: string) => r.seats.find((s) => s.role === role)!;

test("room: nothing is shown as done before it is stored", () => {
  const r = roomOf(full({ frame: null, status: "draft" }), [], null, { ...none, evidence: 0 });
  assert.equal(r.centre, "blank");
  assert.ok(r.seats.every((s) => s.state === "waiting"), "all seats wait");
  assert.deepEqual(r.next, [], "framing is code-only: no seat is lit");
  assert.equal(r.nextKind, "frame");
});

test("room: light mode seats only the real participants and never shows cross-review", () => {
  const r = roomOf(light(), [turn(2, "critical")], null, none);
  assert.equal(r.mode, "light");
  assert.equal(seat(r, "technical").state, "absent");
  assert.equal(seat(r, "creative").state, "absent");
  assert.equal(seat(r, "critical").state, "done");
  assert.equal(seat(r, "critical").reviewed, null, "no review in light mode");
  assert.deepEqual(r.next, ["strategic"], "only the missing advisor is next");
});

test("room: threads exist only for stored reviews; the next step is the chair after the map", () => {
  const advisors: AdvisorRole[] = ["strategic", "technical", "critical", "creative"];
  const turns = [...advisors.map((a) => turn(2, a)), ...advisors.map((a) => turn(3, a)), turn(4, "system")];
  const reviews: ReviewLite[] = [
    { advisor: "strategic", towards: "critical", response: "rebut" },
    { advisor: "critical", towards: "creative", response: "concede" },
    { advisor: "technical", towards: null, response: "concede" },
  ];
  const r = roomOf(full(), turns, null, { ...none, reviews, map: { agreements: 2, disagreements: 1 } });
  assert.equal(r.threads.length, 2, "a review whose peer cannot be resolved draws no thread");
  assert.deepEqual(r.threads[0], { from: "strategic", to: "critical", response: "rebut" });
  assert.equal(r.centre, "mapped");
  assert.deepEqual(r.next, ["chair"]);
});

test("room: a failed synthesis dims the centre, keeps every completed seat, and reports the halt", () => {
  const advisors: AdvisorRole[] = ["strategic", "technical", "critical", "creative"];
  const turns = [...advisors.map((a) => turn(2, a)), ...advisors.map((a) => turn(3, a)), turn(4, "system"), turn(5, "chair", "failed")];
  const r = roomOf(full({ status: "aborted" }), turns, null, { ...none, map: { agreements: 1, disagreements: 1 } });
  assert.equal(r.centre, "failed", "an unverified synthesis is never lit");
  assert.equal(seat(r, "chair").state, "failed");
  assert.ok(advisors.every((a) => seat(r, a).state === "done" && seat(r, a).reviewed === "done"), "prior results are preserved");
  assert.equal(r.halted, "failed");
  assert.deepEqual(r.next, []);
});

test("room: a decision is shown only once recorded", () => {
  const turns = [turn(2, "strategic"), turn(2, "critical"), turn(4, "system"), turn(5, "chair")];
  const pending = roomOf(light({ status: "awaiting_decision" }), turns, { status: "pending", redacted: false }, none);
  assert.equal(pending.centre, "synthesized");
  const approved = roomOf(light({ status: "decided" }), turns, { status: "approved", redacted: false }, { ...none, decided: "approved" });
  assert.equal(approved.centre, "approved");
  const removed = roomOf(light({ status: "aborted" }), turns, { status: "pending", redacted: true }, none);
  assert.equal(removed.centre, "removed");
  assert.equal(removed.halted, "redacted");
});

test("pre-v1 demo turns read as ok only when they validate; nothing else is relaxed", async () => {
  const { turnState, legacyOutput } = await import("../../lib/council/protocol.ts");
  const V = "11111111-1111-4111-8111-111111111111";
  const assessment = { position: "P", arguments: [{ text: "A", citations: [{ id: V, type: "version" }] }], key_assumption: "K", would_change_mind: "W" };
  assert.equal(turnState(assessment), "ok");
  const map = { missing: ["m"], agreements: ["a"], disagreements: ["d"], unresolved_assumptions: [] };
  assert.equal(turnState(map), "ok");
  assert.deepEqual(legacyOutput(map), { agreements: ["a"], disagreements: [{ point: "d", positions: "" }], unresolved_assumptions: [], missing_information: ["m"] });
  const synth = { claims: [{ kind: "fact", text: "t", citations: [] }], recommendation: "r", what_would_change_this: "w" };
  assert.deepEqual((legacyOutput(synth) as { what_would_change: string[] }).what_would_change, ["w"]);
  assert.equal(turnState({ frame: "F", evidence: [{ id: V, type: "version" }] }), "ok");
  // Not relaxed: a failed v1 turn, an empty object, extra keys or over-long text stay failed.
  assert.equal(turnState({ v: 1, status: "failed", inputs: {}, failure: "timeout", position: "P" }), "failed");
  assert.equal(turnState({}), "failed");
  assert.equal(turnState({ ...assessment, injected: "x" }), "failed");
  assert.equal(turnState({ ...assessment, position: "x".repeat(701) }), "failed");
  assert.equal(turnState({ ...synth, claims: [] }), "failed");
});

test("a resumed step shows its successful retry, not the earlier failure", async () => {
  const { shownTurn } = await import("../../lib/council/protocol.ts");
  const failed = { id: "f", content: { status: "failed", reason: "invalid_output" } };
  const ok = { id: "o", content: { status: "ok", output: { recommendation: "r", claims: [] } } };
  assert.equal(shownTurn([failed, ok])?.id, "o");
  assert.equal(shownTurn([ok, failed])?.id, "o");
  // Only failures: the latest one is the one to explain.
  const failed2 = { id: "f2", content: { status: "failed", reason: "timeout" } };
  assert.equal(shownTurn([failed, failed2])?.id, "f2");
  assert.equal(shownTurn([]), undefined);
});
