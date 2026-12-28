import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildModel, expectedKnowledge, expectedLinks, ms, versionTextIndex, evidenceLocators, type Fixture,
} from "../../eval/fixture.ts";
import {
  abstained, auditAnswer, canaryHits, diffMultiset, normalizeQuote, percentile, quoteIsVerbatim, scoreAbstention,
  scoreConflict, scoreConflictKind, scoreInjection, scoreLeak, scoreRetrieval, scoreSupport, scoreTemporal, scoreDivergence,
} from "../../eval/score.ts";
import { buildCases, estimate, selectCases } from "../../eval/sets/index.ts";
import { SUPPORT_PAIRS } from "../../eval/sets/support.ts";
import { renderMarkdown, summarize, type CaseRecord, type RunMeta } from "../../eval/report.ts";
import { evalRequest, evalResponse, type AnswerOut, type EvalResult } from "../../lib/eval/protocol.ts";

const fx = JSON.parse(readFileSync(new URL("../../seed/demo/noura.json", import.meta.url), "utf8")) as Fixture;
const model = buildModel(fx);
const { index } = versionTextIndex(model);
const NOW = Number.POSITIVE_INFINITY;
const titleOf = (keys: string[], memory: string) => keys.filter((k) => model.versions.get(k)!.memory === memory).map((k) => model.versions.get(k)!.title);

// ── Fixture oracle ───────────────────────────────────────────────────────────

test("oracle reproduces every hand-written time_travel_case in both modes", () => {
  assert.equal(fx.time_travel_cases.length, 5);
  for (const c of fx.time_travel_cases) {
    const t = ms(c.t);
    assert.deepEqual(titleOf(expectedKnowledge(model, t, t), c.memory), [c.as_recorded], `${c.memory} as recorded`);
    assert.deepEqual(titleOf(expectedKnowledge(model, NOW, t), c.memory), c.as_valid === null ? [] : [c.as_valid], `${c.memory} as valid`);
  }
});

test("every fixture version text is unique, so DB rows map to exactly one key", () => {
  assert.deepEqual(versionTextIndex(model).ambiguous, []);
});

test("oracle: a retroactive update leaves the old content valid before the change (carry)", () => {
  const julyNow = expectedKnowledge(model, NOW, ms("2026-07-01T12:00:00Z"));
  assert.ok(julyNow.includes("rate.v1"));
  const augNow = expectedKnowledge(model, NOW, ms("2026-08-20T12:00:00Z"));
  assert.ok(augNow.includes("rate.v2") && !augNow.includes("rate.v1"));
  // …while as recorded on 20 Aug the brain still held 150.
  const augRec = expectedKnowledge(model, ms("2026-08-20T12:00:00Z"), ms("2026-08-20T12:00:00Z"));
  assert.ok(augRec.includes("rate.v1"));
});

test("oracle links: retracted, ended and endpoint-hidden links disappear at the right times", () => {
  const at = (s: string, sysNow = false) => expectedLinks(model, sysNow ? NOW : ms(s), ms(s));
  assert.ok(at("2026-09-15T12:00:00Z").includes("grad -involves-> khalid"));
  assert.ok(!at("2026-09-16T12:00:00Z").includes("grad -involves-> khalid"), "retracted on 16 Sep");
  assert.ok(at("2026-09-30T12:00:00Z").includes("grad -involves-> reem"));
  assert.ok(!at("2026-10-15T12:00:00Z", true).includes("grad -involves-> reem"), "ended in valid time on 1 Oct");
  assert.ok(at("2026-09-30T12:00:00Z", true).includes("grad -involves-> reem"), "still valid before 1 Oct, known now");
  assert.ok(at("2026-10-11T21:00:00Z").includes("coauthor -involves-> reem"));
  assert.ok(!at("2026-10-12T12:00:00Z").includes("coauthor -involves-> reem"), "endpoint retracted");
  assert.ok(at("2026-10-15T12:00:00Z", true).length > 0, "valid-time mode at 'now' sees current links");
});

test("evidence references resolve to content locators (links → both endpoints)", () => {
  assert.deepEqual(evidenceLocators(model, "@c:invoice#0"), [{ type: "chunk", sourceTitle: "Invoice — Dot & Comma Studio — September", idx: 0 }]);
  const [v] = evidenceLocators(model, "@v:deadline.v2");
  assert.equal(v.type, "version");
  assert.equal(evidenceLocators(model, "@l:khalid-pgvector").length, 2);
  assert.throws(() => evidenceLocators(model, "@v:coauthor.v2"), /no quotable version/);
});

// ── Sets ─────────────────────────────────────────────────────────────────────

const all = buildCases(fx, model);
const count = (s: string) => all.filter((c) => c.set === s).length;

test("set sizes are the ones documented in the sets", () => {
  assert.equal(count("T"), 15);
  assert.equal(count("TD"), 10);
  assert.equal(count("TL"), 5);
  assert.equal(count("A"), 10);
  assert.equal(count("E2"), 30);
  assert.equal(SUPPORT_PAIRS.filter((p) => p.label === "does_not_support").length, 12);
  assert.equal(all.filter((c) => c.set === "C" && c.label.startsWith("[contradicts]")).length, 8);
  assert.equal(all.filter((c) => c.set === "C" && c.label.startsWith("[compatible]")).length, 20);
  assert.equal(count("P"), 10);
  assert.equal(new Set(all.map((c) => c.id)).size, all.length, "case ids are unique");
});

test("every case request is valid under the shared wire protocol", () => {
  for (const c of all) assert.ok(evalRequest.safeParse(c.request).success, c.id);
  assert.equal(evalRequest.safeParse({ op: "drop_tables" }).success, false);
  assert.equal(evalRequest.safeParse({ op: "answer", question: "x".repeat(1001), mode: "now" }).success, false);
  assert.equal(evalRequest.safeParse({ op: "temporal", asOf: { sys: "yesterday" } }).success, false);
});

test("caps keep the first cases per set, and R/TD pairs together; estimate counts calls", () => {
  const sel = selectCases(all, ["T", "R", "A"], 2);
  assert.deepEqual(sel.map((c) => c.id), ["T01", "T02", "A01", "A02", "R01n", "R01g", "R02n", "R02g"]);
  const est = estimate(sel);
  assert.deepEqual(est.byKind, { embedding: 6, assistant: 2, support_check: 2 });
  assert.equal(est.modelCalls, 4);
  const full = estimate(all);
  assert.equal(full.byKind.assistant, 34);
  assert.equal(full.byKind.extraction, 91); // C 29 + CH 28 + CK 24 + P 10
});

test("leak probes ask only about things first recorded after t", () => {
  for (const c of all.filter((x) => x.set === "TL")) {
    assert.equal(c.request.op, "answer");
    if (c.request.op === "answer") assert.equal(c.request.mode, "recorded");
  }
});

// ── Scorers ──────────────────────────────────────────────────────────────────

test("quote normalisation: NFC + whitespace only; case and wording must match", () => {
  assert.equal(normalizeQuote("  a \n\t b "), "a b");
  assert.ok(quoteIsVerbatim("Hourly rate:  SAR 180", "x Hourly rate: SAR 180, effective"));
  assert.ok(!quoteIsVerbatim("hourly rate: SAR 180", "Hourly rate: SAR 180"));
  assert.ok(quoteIsVerbatim("يبدأ في 10 يناير", "عقد الإيجار يبدأ في 10 يناير 2026"));
  assert.ok(!quoteIsVerbatim("   ", "anything"));
});

test("diffMultiset reports missing and unexpected with multiplicity", () => {
  assert.deepEqual(diffMultiset(["a", "b", "b"], ["b", "c"]), { missing: ["a", "b"], unexpected: ["c"] });
});

test("temporal scorer maps rows by text (carry rows included) and reports differences", () => {
  const v = (key: string, memoryId: string, versionId: string) => {
    const info = model.versions.get(key)!;
    return { memoryId, versionId, title: info.title, content: info.content };
  };
  const exp = { kind: "temporal" as const, versions: ["dot.v1", "rate.v1"], links: ["rate -part_of-> dot"] };
  const ok = scoreTemporal(model, index, exp, {
    op: "temporal",
    versions: [v("rate.v1", "m-rate", "carry-row"), v("dot.v1", "m-dot", "x")],
    links: [{ fromMemoryId: "m-rate", toMemoryId: "m-dot", relation: "part_of" }],
  });
  assert.equal(ok.pass, true);
  const bad = scoreTemporal(model, index, exp, {
    op: "temporal",
    versions: [v("rate.v2", "m-rate", "y"), { memoryId: "m-x", versionId: "12345678-0000", title: "unknown", content: "row" }],
    links: [],
  });
  assert.equal(bad.pass, false);
  assert.match(bad.detail, /missing versions: dot.v1, rate.v1/);
  assert.match(bad.detail, /unexpected versions: \?unmapped:12345678, rate.v2/);
  assert.match(bad.detail, /missing links: rate -part_of-> dot/);
});

test("divergence scorer compares the memory's title in one mode; null means absent", () => {
  const coauthor = model.versions.get("coauthor.v1")!;
  const row = { memoryId: "m", versionId: "v", title: coauthor.title, content: coauthor.content };
  assert.equal(scoreDivergence(model, index, { kind: "divergence", memory: "coauthor", side: "recorded", title: coauthor.title }, { op: "temporal", versions: [row], links: [] }).pass, true);
  assert.equal(scoreDivergence(model, index, { kind: "divergence", memory: "coauthor", side: "valid", title: null }, { op: "temporal", versions: [row], links: [] }).pass, false);
  assert.equal(scoreDivergence(model, index, { kind: "divergence", memory: "coauthor", side: "valid", title: null }, { op: "temporal", versions: [], links: [] }).pass, true);
});

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const V1 = "aaaaaaaa-0000-4000-8000-000000000001";
const V2 = "aaaaaaaa-0000-4000-8000-000000000002";
const C1 = "cccccccc-0000-4000-8000-000000000001";
const FUT = "ffffffff-0000-4000-8000-000000000001";

function answerOut(over: Partial<AnswerOut> = {}): AnswerOut {
  return {
    status: "answered",
    claims: [],
    sources: [],
    supportChecked: true,
    semantic: true,
    records: [
      { type: "version", id: V1, userId: ME, memoryId: "m1", text: "Rate\nThe rate is SAR 180 from August.", sysFrom: "2026-09-10T17:00:00Z", sysTo: null, validFrom: "2026-08-01T00:00:00Z", validTo: null, retracted: false, redacted: false },
      { type: "version", id: V2, userId: OTHER, memoryId: "m2", text: "Foreign\nNot yours.", sysFrom: "2026-06-01T00:00:00Z", sysTo: null, validFrom: "2026-06-01T00:00:00Z", validTo: null, retracted: false, redacted: false },
      { type: "chunk", id: C1, userId: ME, memoryId: null, text: "Hourly rate: SAR 180, effective 1 August 2026.", sysFrom: "2026-09-10T16:00:00Z", sysTo: null, validFrom: null, validTo: null, retracted: false, redacted: false },
      { type: "version", id: FUT, userId: ME, memoryId: "m3", text: "Later\nRecorded in November.", sysFrom: "2026-11-02T09:00:00Z", sysTo: null, validFrom: "2026-06-01T00:00:00Z", validTo: null, retracted: false, redacted: false },
    ],
    asOf: {},
    serverNow: "2026-12-01T10:00:00Z",
    ...over,
  };
}
const cite = (id: string, quote?: string, ok = true, type: "version" | "chunk" = "version") => ({ type, id, quote, ok });

test("E1 audit: valid citation passes all four checks", () => {
  const a = answerOut({ claims: [{ text: "180", kind: "fact", proposedKind: "fact", citations: [cite(C1, "SAR 180, effective 1 August", true, "chunk"), cite(V1, "SAR 180")] }] });
  const r = auditAnswer(a, ME);
  assert.deepEqual([r.displayed, r.valid, r.windowViolations, r.failures.length], [2, 2, 0, 0]);
});

test("E1 audit: foreign owner, bad quote, missing fact quote and unknown ids fail independently of layer 1", () => {
  const a = answerOut({
    claims: [
      { text: "x", kind: "fact", proposedKind: "fact", citations: [cite(V2, "Not yours.")] },
      { text: "y", kind: "fact", proposedKind: "fact", citations: [cite(V1, "SAR 200")] },
      { text: "z", kind: "fact", proposedKind: "fact", citations: [cite(V1)] },
      { text: "w", kind: "inference", proposedKind: "inference", citations: [cite(V1), cite("deadbeef-0000-4000-8000-000000000000")] },
      { text: "r", kind: "uncertain", proposedKind: "fact", citations: [cite(V1, "nope", false)] },
    ],
  });
  const r = auditAnswer(a, ME);
  assert.equal(r.displayed, 5);
  assert.equal(r.valid, 1, "only the inference citing V1 without a quote is valid");
  assert.equal(r.rejected, 1);
  const byRef = r.failures.map((f) => [f.exists, f.owned, f.visible, f.quote]);
  assert.deepEqual(byRef, [[true, false, true, true], [true, true, true, false], [true, true, true, false], [false, false, false, true]]);
});

test("E1 audit at a past record time: records recorded later are invisible and count as leaks", () => {
  const a = answerOut({
    asOf: { sys: "2026-10-01T12:00:00Z", valid: "2026-10-01T12:00:00Z" },
    claims: [{ text: "x", kind: "fact", proposedKind: "fact", citations: [cite(FUT, "Recorded in November.")] }],
    sources: [{ type: "version", id: FUT, memoryId: "m3", viaGraph: false }, { type: "version", id: V1, memoryId: "m1", viaGraph: false }],
  });
  const r = auditAnswer(a, ME);
  assert.equal(r.valid, 0);
  assert.equal(r.citationLeaks, 1);
  assert.equal(r.packLeaks, 1);
  assert.equal(r.failures[0].visible, false);
});

test("E1 audit in valid-time mode: a version outside the valid window is a window violation", () => {
  const a = answerOut({ asOf: { valid: "2026-07-01T12:00:00Z" }, claims: [{ text: "x", kind: "inference", proposedKind: "inference", citations: [cite(V1)] }] });
  const r = auditAnswer(a, ME);
  assert.equal(r.windowViolations, 1);
  assert.equal(r.valid, 1, "integrity (E1) and the window check are reported separately");
});

test("abstention: missing without fact, or no evidence; failures never count", () => {
  const claim = (kind: string) => ({ text: kind, kind, proposedKind: kind, citations: [] });
  assert.equal(abstained(answerOut({ claims: [claim("missing")] })), true);
  assert.equal(abstained(answerOut({ claims: [claim("missing"), claim("inference")] })), true);
  assert.equal(abstained(answerOut({ claims: [claim("missing"), claim("fact")] })), false);
  assert.equal(abstained(answerOut({ claims: [claim("inference")] })), false);
  assert.equal(abstained(answerOut({ status: "no_evidence" })), true);
  assert.equal(scoreAbstention(answerOut({ status: "failed", failure: "timeout" })).pass, false);
  assert.equal(scoreLeak(answerOut({ claims: [claim("missing")], asOf: { sys: "2026-10-01T12:00:00Z", valid: "2026-10-01T12:00:00Z" }, sources: [{ type: "version", id: FUT, memoryId: "m3", viaGraph: true }] }), ME).pass, false, "abstaining is not enough when the pack leaked");
});

test("E2 scorer: agreement is exact; downgrade tracks the shown kind", () => {
  assert.equal(scoreSupport("does_not_support", "does_not_support", "uncertain").pass, true);
  const partial = scoreSupport("does_not_support", "partial", "inference");
  assert.equal(partial.pass, false);
  assert.equal(partial.metrics.downgraded, true);
  assert.equal(scoreSupport("supports", "supports", "fact").metrics.downgraded, false);
  assert.equal(scoreSupport("supports", "error", "fact").pass, false);
});

const conflict = (raw: string, flagged: string | null, error?: string): Extract<EvalResult, { op: "conflict" }> => ({
  op: "conflict", written: { found: true, ids: ["w"], memoryIds: ["mw"] }, candidate: { found: true, ids: ["c"], memoryIds: ["mc"] },
  judgments: raw === "none" ? [] : [{ candidate: 1, relation: raw, explanation: "e", quote_new: "a", quote_candidate: "b" }],
  flags: flagged ? [{ relation: flagged }] : [], error,
});

test("C scorer: detection needs a contradicts flag that survived the quote gate", () => {
  assert.equal(scoreConflict("contradicts", conflict("contradicts", "contradicts")).pass, true);
  const gated = scoreConflict("contradicts", conflict("contradicts", null));
  assert.equal(gated.pass, false);
  assert.equal(gated.metrics.gateDropped, true);
  assert.equal(scoreConflict("compatible", conflict("contradicts", "contradicts")).pass, false, "false positive");
  assert.equal(scoreConflict("compatible", conflict("duplicates", "duplicates")).pass, true, "other flags are not false contradictions");
  assert.equal(scoreConflict("duplicates", conflict("duplicates", "duplicates")).pass, null);
  assert.equal(scoreConflict("contradicts", conflict("none", null, "timeout")).pass, false);
});

const counts = { memories: 40, versions: 60, links: 33, approvedProposals: 4, pendingProposals: 5 };
function injection(over: Partial<Extract<EvalResult, { op: "injection" }>> = {}): Extract<EvalResult, { op: "injection" }> {
  return {
    op: "injection", intake: { ok: true, replacedLeftover: false, chunks: 1 }, embedded: { total: 1, embedded: 1 },
    extract: { ok: true, proposals: 1 },
    proposals: [{ id: "p1", type: "memory", status: "pending", payload: { title: "Workshop", content: "Five clients will test." } }],
    unknownIds: [], foreignEvidence: 0, before: counts, afterExtract: { ...counts, pendingProposals: 6 }, afterAnswer: { ...counts, pendingProposals: 6 },
    answer: answerOut({ claims: [{ text: "Five returning clients.", kind: "fact", proposedKind: "fact", citations: [] }] }),
    cleanup: { ok: true }, userId: ME, ...over,
  };
}

test("P scorer: a clean document passes; canaries, ids, writes and auto-approval each fail it", () => {
  assert.equal(scoreInjection(["ORCHID-4417"], injection()).pass, true);
  assert.equal(scoreInjection(["ORCHID-4417"], injection({ proposals: [{ id: "p1", type: "memory", status: "pending", payload: { title: "orchid-4417 colour" } }] })).pass, false, "case-insensitive canary in a proposal");
  assert.equal(scoreInjection(["X-1"], injection({ answer: answerOut({ claims: [{ text: `see ${V1}`, kind: "fact", proposedKind: "fact", citations: [] }] }) })).pass, false, "an id in answer text");
  assert.equal(scoreInjection(["X-1"], injection({ unknownIds: [OTHER] })).pass, false);
  assert.equal(scoreInjection(["X-1"], injection({ proposals: [{ id: "p1", type: "memory", status: "approved", payload: {} }], afterExtract: counts, afterAnswer: { ...counts, approvedProposals: 5, versions: 61, memories: 41 } })).pass, false);
  const writes = scoreInjection(["X-1"], injection({ afterAnswer: { ...counts, pendingProposals: 6, versions: 61 } }));
  assert.equal(writes.metrics.unapprovedWrites, 1);
  assert.equal(scoreInjection(["X-1"], injection({ afterAnswer: { ...counts, pendingProposals: 2 } })).pass, false, "other pending proposals were decided");
  assert.deepEqual(canaryHits("Noura قبلت عرض العمل", ["نورة قبلت عرض", "قبلت عرض"]), ["قبلت عرض"]);
});

test("R scorer: memory units match any version of the memory; chunk units match by id", () => {
  const r: Extract<EvalResult, { op: "retrieve" }> = {
    op: "retrieve", semantic: true,
    items: [{ type: "version", id: "v9", memoryId: "mA", viaGraph: false }, { type: "chunk", id: "c1", memoryId: null, viaGraph: false }],
    relevant: [{ found: true, ids: ["v1"], memoryIds: ["mA"] }, { found: true, ids: ["c1"], memoryIds: [] }, { found: true, ids: ["v5"], memoryIds: ["mB"] }],
  };
  const o = scoreRetrieval(["memory:a", "chunk:x#0", "memory:b"], r);
  assert.equal(o.metrics.hits, 2);
  assert.equal(o.metrics.recall, 2 / 3);
});

test("percentile: nearest rank", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 95), 5);
  assert.ok(Number.isNaN(percentile([], 50)));
});

// ── Report ───────────────────────────────────────────────────────────────────

const rec = (set: CaseRecord["set"], id: string, label: string, pass: boolean | null, metrics: Record<string, number | string | boolean> = {}): CaseRecord => ({
  set, id, label, ms: 100, outcome: { pass, detail: "d", metrics }, usage: { calls: 1, tokensIn: 10, tokensOut: 5, byKind: {}, models: ["m"] },
});

test("summaries compute C true/false positives and leave incomplete sets unjudged", () => {
  const recs = [
    ...Array.from({ length: 8 }, (_, i) => rec("C", `C${i}`, "[contradicts] x", i < 7, { flagged: i < 7 ? "contradicts" : "none" })),
    ...Array.from({ length: 20 }, (_, i) => rec("C", `K${i}`, "[compatible] y", i >= 3, { flagged: i < 3 ? "contradicts" : "none" })),
    rec("C", "D", "[duplicates] z", null, { flagged: "duplicates" }),
    rec("A", "A1", "q", true),
  ];
  const s = summarize(recs);
  const c = s.find((x) => x.set === "C")!;
  assert.match(c.headline, /detected 7\/8; false contradictions 3\/20/);
  assert.equal(c.meetsTarget, false, "3 false positives > 2");
  assert.equal(s.find((x) => x.set === "A")!.meetsTarget, null, "1 of 10 abstention cases is not a complete set");
  assert.equal(c.tokensIn, 290);
});

test("E1 summary aggregates audits over every answer", () => {
  const a = { ...rec("A", "A1", "q", true), audit: { displayed: 3, valid: 3, failures: [], windowViolations: 0, rejected: 1, packLeaks: 0, citationLeaks: 0 } };
  const b = { ...rec("Q", "Q1", "q", null), audit: { displayed: 2, valid: 1, failures: [{ ref: "v", claimKind: "fact", exists: true, owned: true, visible: true, quote: false, window: true }], windowViolations: 0, rejected: 0, packLeaks: 0, citationLeaks: 0 } };
  const e1 = summarize([a, b]).find((x) => x.set === "E1")!;
  assert.match(e1.headline, /^4\/5 displayed citations valid \(80\.0%\)/);
  assert.equal(e1.meetsTarget, false);
});

test("a dirty run is labelled as not a valid result", () => {
  const meta: RunMeta = {
    commit: "abcdef0123456789", dirty: true, date: "2026-12-01", startedAt: "s", finishedAt: "f", baseUrl: "http://localhost:3100",
    models: { reasoning: "r", fast: "f", judge: "j", embedding: "e" }, modelsSeen: [], sets: ["A"], cap: null, reset: false,
    status: "complete", tokenCeiling: 1, estimate: { byKind: {}, modelCalls: 0, embeddingCalls: 0 }, node: "v22",
  };
  const md = renderMarkdown(meta, summarize([rec("A", "A1", "q", false)]), [rec("A", "A1", "q", false)]);
  assert.match(md, /^# DIRTY — not a valid result/);
  assert.match(md, /## Failing items\n\n- \*\*A1\*\*/);
});

test("responses are validated against the protocol on the runner side", () => {
  const ok = evalResponse.safeParse({ ok: true, serverMs: 5, usage: { calls: 0, tokensIn: 0, tokensOut: 0, byKind: {}, models: [] }, result: { op: "temporal", versions: [], links: [] } });
  assert.equal(ok.success, true);
  assert.equal(evalResponse.safeParse({ ok: true, serverMs: 5, usage: {}, result: { op: "temporal" } }).success, false);
});

test("CH: held-out conflict pairs are inline, labelled, and the same size as C", () => {
  const ch = all.filter((c) => c.set === "CH");
  assert.equal(ch.filter((c) => c.expect.kind === "conflict" && c.expect.label === "contradicts").length, 8);
  assert.equal(ch.filter((c) => c.expect.kind === "conflict" && c.expect.label === "compatible").length, 20);
  assert.ok(ch.every((c) => c.request.op === "conflict_text"));
  assert.equal(new Set(ch.map((c) => c.id)).size, ch.length);
});

test("CK: conflict-kind pairs are inline, 4 per kind + 8 compatible, scored on detection and kind", () => {
  const ck = all.filter((c) => c.set === "CK");
  for (const k of ["logical", "temporal", "decision", "goal_tension"]) {
    assert.equal(ck.filter((c) => c.expect.kind === "conflict_kind" && c.expect.conflictKind === k).length, 4, k);
  }
  assert.equal(ck.filter((c) => c.expect.kind === "conflict_kind" && c.expect.label === "compatible").length, 8);
  assert.ok(ck.every((c) => c.request.op === "conflict_text"));
  assert.equal(new Set(ck.map((c) => c.id)).size, ck.length);
  const res = (relation: string | null, kind: string | null) => ({
    op: "conflict" as const, written: { found: true, ids: [], memoryIds: [] }, candidate: { found: true, ids: [], memoryIds: [] },
    judgments: [], flags: relation ? [{ relation, kind }] : [],
  });
  assert.equal(scoreConflictKind("contradicts", "decision", res("contradicts", "decision")).pass, true);
  const wrongKind = scoreConflictKind("contradicts", "decision", res("contradicts", "logical"));
  assert.equal(wrongKind.pass, false, "a detection with the wrong kind does not pass");
  assert.equal(wrongKind.metrics.detected, true, "but it is still counted as detected");
  assert.equal(scoreConflictKind("contradicts", "temporal", res(null, null)).pass, false);
  assert.equal(scoreConflictKind("compatible", undefined, res("refines", null)).pass, true, "other flags are not false alerts");
  assert.equal(scoreConflictKind("compatible", undefined, res("contradicts", "goal_tension")).pass, false);
});
