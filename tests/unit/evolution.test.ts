import { test } from "node:test";
import assert from "node:assert/strict";
import { closedBy, currentVersions, dayKey, defaultComparePair, groupByDay, latestTitle, latestVersionNo, provenanceOf, visibleAt } from "../../lib/memory/timeline.ts";
import { diffLinks, diffMemories } from "../../lib/diff/snapshot.ts";
import { candidateQuery, exactDuplicates, isPracticalKind, selectFlags, type Judgment } from "../../lib/memory/conflict-judge.ts";
import { feedQuerySchema, flagConflictSchema, resolveConflictSchema, versionPairSchema } from "../../lib/memory/schemas.ts";
import type { ChangeType, HistoryRow } from "../../lib/supabase/types.ts";

const ID = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];

// A memory with the shape record_change produces (J2, pinned in supabase/tests/database/06): v1 created;
// the update from 1 Sep closes v1, re-asserts its earlier part first (v2, carry), then writes v3;
// later v4 corrects v3's text. Numbering matches the database.
const T1 = "2026-06-01T09:00:00.000Z";
const T2 = "2026-09-02T10:00:00.000Z";
const T3 = "2026-10-05T08:00:00.000Z";
function row(p: Partial<HistoryRow> & { version_id: string; version_no: number; change_type: ChangeType }): HistoryRow {
  return {
    title: "Graduation project stack", content: "Firebase", epistemic_status: "fact", change_reason: null, supersedes_version_id: null,
    retracted: false, valid_from: "2026-06-01T00:00:00.000Z", valid_to: null, sys_from: T1, sys_to: null, origin: "user", proposal_id: null,
    source_id: null, source_deleted: false, redacted_at: null, ...p,
  };
}
const history: HistoryRow[] = [
  row({ version_id: "v1", version_no: 1, change_type: "create", sys_to: T2 }),
  row({ version_id: "v2", version_no: 2, change_type: "carry", valid_to: "2026-09-01T00:00:00.000Z", sys_from: T2, supersedes_version_id: "v1" }),
  row({ version_id: "v3", version_no: 3, change_type: "update", content: "Supabase", change_reason: "moved", valid_from: "2026-09-01T00:00:00.000Z", sys_from: T2, sys_to: T3 }),
  row({ version_id: "v4", version_no: 4, change_type: "correct", content: "Supabase + pgvector", change_reason: "typo", valid_from: "2026-09-01T00:00:00.000Z", sys_from: T3, proposal_id: ID[0], origin: "inbox" }),
];

test("timeline: current versions cover different valid periods, ordered by valid time", () => {
  assert.deepEqual(currentVersions(history).map((v) => v.version_no), [2, 4]);
  const withRedacted = [...history.slice(0, 3), { ...history[3], redacted_at: T3, content: null, title: null }];
  assert.deepEqual(currentVersions(withRedacted).map((v) => v.version_no), [2], "redacted versions are not current");
  const retracted = [...history, row({ version_id: "v5", version_no: 5, change_type: "retract", retracted: true, content: null, title: null, sys_from: T3 })];
  assert.ok(!currentVersions(retracted).some((v) => v.version_no === 5), "retraction tombstones are not current");
});

test("timeline: each closed version knows the user change that closed it (carry never counts)", () => {
  const map = closedBy(history);
  assert.equal(map.get("v1")?.version_no, 3, "closed by the update, not by the carry written at the same instant");
  assert.equal(map.get("v3")?.change_type, "correct");
  assert.equal(map.has("v2"), false, "still open");
  assert.equal(map.has("v4"), false);
});

test("timeline: visibleAt mirrors knowledge_at in both modes (J3)", () => {
  const now = "2026-12-01T00:00:00.000Z";
  // Recorded on 1 Aug: only v1 existed.
  assert.equal(visibleAt(history, { sys: "2026-08-01T23:59:59.999Z", valid: "2026-08-01T23:59:59.999Z" }, now)?.version_no, 1);
  // Recorded on 20 Sep about 20 Sep: v3 (before the correction).
  assert.equal(visibleAt(history, { sys: "2026-09-20T23:59:59.999Z", valid: "2026-09-20T23:59:59.999Z" }, now)?.version_no, 3);
  // Valid on 20 Sep, as known now: the correction v4.
  assert.equal(visibleAt(history, { valid: "2026-09-20T23:59:59.999Z" }, now)?.version_no, 4);
  // Valid on 1 Aug, as known now: the carry v2 (v1's content for the unchanged period).
  assert.equal(visibleAt(history, { valid: "2026-08-01T23:59:59.999Z" }, now)?.version_no, 2);
  // Before anything was recorded.
  assert.equal(visibleAt(history, { sys: "2026-05-01T00:00:00.000Z", valid: "2026-05-01T00:00:00.000Z" }, now), null);
  // Now.
  assert.equal(visibleAt(history, {}, now)?.version_no, 4);
});

test("timeline: expected version, latest title, provenance", () => {
  assert.equal(latestVersionNo(history), 4);
  assert.equal(latestVersionNo([]), 0);
  assert.equal(latestTitle([...history, row({ version_id: "v5", version_no: 5, change_type: "retract", title: null, content: null, retracted: true })]), "Graduation project stack");
  assert.equal(provenanceOf(history[0]), "user");
  assert.equal(provenanceOf(history[1]), "system");
  assert.equal(provenanceOf(history[3]), "approved_proposal");
});

test("timeline: default compare pair skips carry versions and redacted content", () => {
  assert.deepEqual(defaultComparePair(history), { a: 3, b: 4 });
  assert.deepEqual(defaultComparePair(history, { b: 3 }), { a: 1, b: 3 }, "the carry v2 is skipped as predecessor");
  assert.deepEqual(defaultComparePair(history, { a: 1, b: 4 }), { a: 1, b: 4 });
  assert.deepEqual(defaultComparePair(history, { a: 4, b: 4 }), { a: 3, b: 4 }, "same version twice falls back to predecessor");
  assert.deepEqual(defaultComparePair(history, { b: 99 }), { a: 3, b: 4 }, "unknown numbers are ignored");
  assert.equal(defaultComparePair([history[0]]), null, "nothing to compare with one version");
  const redacted = history.map((v) => (v.version_no === 3 ? { ...v, content: null } : v));
  assert.deepEqual(defaultComparePair(redacted), { a: 1, b: 4 });
});

test("feed: grouped by UTC day, order kept", () => {
  const items = [{ sys_from: "2026-09-02T23:59:00Z" }, { sys_from: "2026-09-02T00:01:00Z" }, { sys_from: "2026-09-01T12:00:00+03:00" }];
  assert.deepEqual(groupByDay(items).map((g) => [g.day, g.items.length]), [["2026-09-02", 2], ["2026-09-01", 1]]);
  assert.equal(dayKey("2026-09-01T23:30:00-02:00"), "2026-09-02");
});

// scripted fixture with known changes, exact match.
test("snapshot diff: added / removed / changed memories match the SQL rule (title or content)", () => {
  const m = (id: string, v: string, title: string, content: string) => ({ memory_id: id, version_id: v, version_no: 1, title, content });
  const a = [m("stack", "s1", "Stack", "Firebase"), m("gone", "g1", "Old plan", "x"), m("same", "x1", "Same", "y"), m("moved", "p1", "Period only", "z")];
  const b = [m("stack", "s2", "Stack", "Supabase"), m("new", "n1", "New idea", "w"), m("same", "x1", "Same", "y"), m("moved", "p2", "Period only", "z")];
  const d = diffMemories(a, b);
  assert.deepEqual(d.added.map((x) => x.memory_id), ["new"]);
  assert.deepEqual(d.removed.map((x) => x.memory_id), ["gone"]);
  assert.deepEqual(d.changed.map((x) => [x.before.version_id, x.after.version_id]), [["s1", "s2"]]);
  assert.equal(d.unchanged, 2, "a new version with identical title/content is not a change");
});

test("snapshot diff: links keyed by (from, to, relation); reason change is a change", () => {
  const l = (id: string, from: string, to: string, rel: string, reason: string) => ({ link_id: id, from_memory_id: from, to_memory_id: to, relation_type: rel, reason });
  const a = [l("1", "p", "s", "depends_on", "needs it"), l("2", "p", "q", "supports", "helps"), l("3", "x", "y", "relates_to", "r")];
  const b = [l("1b", "p", "s", "depends_on", "needs it"), l("4", "p", "q", "contradicts", "conflicts"), l("3", "x", "y", "relates_to", "r2")];
  const d = diffLinks(a, b);
  assert.deepEqual(d.added.map((x) => x.link_id), ["4"]);
  assert.deepEqual(d.removed.map((x) => x.link_id), ["2"]);
  assert.deepEqual(d.changed.map((x) => x.after.link_id), ["3"]);
  assert.equal(d.unchanged, 1, "re-recorded link with the same meaning is unchanged");
});

test("conflict gate: compatible dropped, quotes verified verbatim, unknown/duplicate candidates ignored", () => {
  const written = { versionId: "new", text: "Graduation project stack\nWe moved the backend to Supabase." };
  const candidates = [
    { versionId: "c1", text: "Old note\nThe graduation project uses Firebase for auth and data." },
    { versionId: "c2", text: "Portfolio\nShip in September." },
  ];
  const j = (p: Partial<Judgment>): Judgment => ({ candidate: 1, relation: "contradicts", kind: "logical", explanation: "Backend differs.", quote_new: "backend to Supabase", quote_candidate: "uses Firebase", ...p });
  const flags = selectFlags(
    [
      j({}),
      j({ explanation: "duplicate judgment of the same candidate" }),
      j({ candidate: 2, relation: "compatible" }),
      j({ candidate: 3 }),
      j({ candidate: 0 }),
    ],
    written,
    candidates,
  );
  assert.deepEqual(flags, [{ versionId: "c1", relation: "contradicts", kind: "logical", explanation: "Backend differs." }]);
  assert.deepEqual(selectFlags([j({ quote_candidate: "uses MongoDB" })], written, candidates), [], "fabricated quote → discarded");
  assert.deepEqual(selectFlags([j({ quote_new: "" })], written, candidates), [], "empty quote → discarded");
  assert.deepEqual(selectFlags([j({ quote_new: "backend   to\nSupabase" })], written, candidates).length, 1, "whitespace-insensitive");
  assert.deepEqual(selectFlags([j({ explanation: "   " })], written, candidates), [], "no explanation → nothing flagged");
});

test("conflict gate: Arabic quotes", () => {
  const written = { versionId: "n", text: "قررنا نقل المشروع إلى Supabase" };
  const candidates = [{ versionId: "c", text: "المشروع يعتمد على Firebase" }];
  const flags = selectFlags([{ candidate: 1, relation: "contradicts", kind: "logical", explanation: "تعارض في قاعدة البيانات.", quote_new: "إلى Supabase", quote_candidate: "على Firebase" }], written, candidates);
  assert.equal(flags.length, 1);
});

test("conflict kinds: kept on contradictions only; none or a stray kind is never stored", () => {
  const written = { versionId: "n", text: "Plan: subscribe to the design tools in January." };
  const candidates = [{ versionId: "c", text: "Rule: no new subscriptions until June." }];
  const j = (p: Partial<Judgment>): Judgment => ({ candidate: 1, relation: "contradicts", kind: "decision", explanation: "The rule rules out the plan.", quote_new: "subscribe to the design tools", quote_candidate: "no new subscriptions", ...p });
  assert.equal(selectFlags([j({})], written, candidates)[0].kind, "decision");
  assert.equal(selectFlags([j({ kind: "goal_tension" })], written, candidates)[0].kind, "goal_tension");
  assert.equal(selectFlags([j({ kind: "none" })], written, candidates)[0].kind, null, "a contradiction without a kind stays unclassified");
  assert.equal(selectFlags([j({ relation: "refines", kind: "temporal" })], written, candidates)[0].kind, null, "other relations never carry a kind");
  for (const k of ["temporal", "decision", "goal_tension"] as const) assert.equal(isPracticalKind(k), true, k);
  assert.equal(isPracticalKind("logical"), false);
  assert.equal(isPracticalKind(null), false);
});

test("candidate query: distinctive words joined with or, bounded", () => {
  const q = candidateQuery("Graduation project stack", "We use the Supabase stack and the Supabase auth.");
  assert.ok(q.includes("supabase") && q.includes("graduation") && q.includes(" or "));
  assert.ok(!/\bthe\b/.test(q), "stop words removed");
  assert.equal(q.split(" or ").filter((w) => w === "supabase").length, 1, "deduplicated");
  assert.ok(candidateQuery("x", Array.from({ length: 200 }, (_, i) => `word${"x".repeat(60)}${i}`).join(" ")).length <= 1000);
  assert.ok(candidateQuery("مشروع التخرج", "ننتقل إلى قاعدة بيانات جديدة").includes("قاعدة"));
  assert.equal(candidateQuery("", ""), "");
});

test("schemas: flag and resolve conflicts", () => {
  assert.equal(flagConflictSchema.safeParse({ versionA: ID[0], versionB: ID[1], relation: "contradicts", explanation: "Firebase vs Supabase" }).success, true);
  assert.equal(flagConflictSchema.safeParse({ versionA: ID[0], versionB: ID[0], relation: "contradicts", explanation: "x" }).success, false, "self-conflict");
  assert.equal(flagConflictSchema.safeParse({ versionA: ID[0], versionB: ID[1], relation: "contradicts", kind: "goal_tension", explanation: "x" }).success, true, "a typed contradiction");
  assert.equal(flagConflictSchema.safeParse({ versionA: ID[0], versionB: ID[1], relation: "refines", kind: "logical", explanation: "x" }).success, false, "a kind only on contradictions");
  assert.equal(flagConflictSchema.safeParse({ versionA: ID[0], versionB: ID[1], relation: "contradicts", kind: "other", explanation: "x" }).success, false, "unknown kind");
  assert.equal(flagConflictSchema.safeParse({ versionA: ID[0], versionB: ID[1], relation: "compatible", explanation: "x" }).success, false, "compatible is not a conflict");
  assert.equal(flagConflictSchema.safeParse({ versionA: ID[0], versionB: ID[1], relation: "refines", explanation: " " }).success, false, "explanation required");
  assert.equal(resolveConflictSchema.safeParse({ id: ID[2], status: "resolved", resolution: "superseded" }).success, true);
  assert.equal(resolveConflictSchema.safeParse({ id: ID[2], status: "open", resolution: "x" }).success, false, "cannot re-open");
  assert.equal(resolveConflictSchema.safeParse({ id: ID[2], status: "dismissed", resolution: "" }).success, false, "every resolution is written");
  assert.equal(resolveConflictSchema.safeParse({ id: ID[2], status: "resolved", resolution: "x".repeat(1001) }).success, false);
});

test("schemas: evolution URL parameters fall back instead of failing", () => {
  assert.equal(feedQuerySchema.parse({ type: "correct" }).type, "correct");
  const bad = feedQuerySchema.parse({ type: "carry", before: "nonsense" });
  assert.equal(bad.type, undefined, "carry is never a filter");
  assert.equal(bad.before, undefined);
  assert.equal(feedQuerySchema.parse({ before: "2026-09-02T10:00:00.123456+00:00" }).before, "2026-09-02T10:00:00.123456+00:00");
  const p = versionPairSchema.parse({ a: "2", b: "x" });
  assert.equal(p.a, 2);
  assert.equal(p.b, undefined);
  const q = versionPairSchema.parse({ a: "-1", b: "1.5" });
  assert.equal(q.a ?? q.b, undefined);
});

test("exactDuplicates: identical text (NFC + whitespace) is flagged without the model; anything else goes to the judge", () => {
  const w = { title: "موعد التسليم", content: "التسليم يوم  15 مارس." };
  const found = [
    { id: "v1", title: "موعد التسليم", content: "التسليم يوم 15 مارس." },
    { id: "v2", title: "موعد التسليم", content: "التسليم يوم 20 مارس." },
    { id: "v3", title: null, content: null },
  ];
  const { flags, rest } = exactDuplicates(w, found);
  assert.deepEqual(flags.map((f) => [f.versionId, f.relation, f.kind]), [["v1", "duplicates", null]]);
  assert.match(flags[0].explanation, /مطابق/);
  assert.deepEqual(rest.map((c) => c.id), ["v2", "v3"]);
  const en = exactDuplicates({ title: "Deadline", content: "March 15." }, [{ id: "e1", title: "Deadline", content: "March 15." }]);
  assert.equal(en.flags[0].explanation, "The text is identical to an existing memory.");
  assert.equal(en.rest.length, 0, "nothing left → no model call");
});
