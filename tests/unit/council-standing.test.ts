import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeSnapshot, pickStanding, type StandingCandidate } from "../../lib/council/standing.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const c = (n: number, kind: string, title: string, sys = "2026-11-01T00:00:00Z", content = ""): StandingCandidate => ({
  memory_id: id(100 + n), version_id: id(n), kind, title, content, sys_from: sys,
});

test("standing: only goals, preferences and beliefs; nothing when the account holds none", () => {
  assert.deepEqual(pickStanding([c(1, "fact", "a"), c(2, "project", "b")], "anything", new Set()), []);
  assert.deepEqual(pickStanding([], "anything", new Set()), []);
});

test("standing: one of each kind first, question overlap ranks within a kind", () => {
  const known = [
    c(1, "goal", "learn piano", "2026-11-05T00:00:00Z"),
    c(2, "goal", "move abroad for work", "2026-10-01T00:00:00Z"),
    c(3, "preference", "decide slowly with written notes"),
    c(4, "belief", "health before career"),
    c(5, "goal", "finish the book"),
  ];
  const refs = pickStanding(known, "should I accept the work offer abroad?", new Set());
  assert.deepEqual(refs.map((r) => r.id), [id(2), id(3), id(4)]);
  assert.ok(refs.every((r) => r.type === "version"));
});

test("standing: versions already cited by the question search are not repeated", () => {
  const known = [c(1, "goal", "g1"), c(2, "goal", "g2"), c(3, "preference", "p")];
  const refs = pickStanding(known, "q", new Set([id(1)]), 3);
  assert.ok(!refs.some((r) => r.id === id(1)));
  assert.equal(refs.length, 2);
});

test("snapshot: best hits, then standing, then the rest, within the cap", () => {
  const h = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ type: "version" as const, id: id(n) }));
  const s = [8, 9].map((n) => ({ type: "version" as const, id: id(n) }));
  assert.deepEqual(mergeSnapshot(h, s, 8).map((r) => r.id), [1, 2, 3, 4, 5, 8, 9, 6].map(id));
  assert.deepEqual(mergeSnapshot([], s, 8).map((r) => r.id), [8, 9].map(id));
  // A goal that is also a lower search hit takes one place, not two.
  assert.deepEqual(mergeSnapshot(h, [{ type: "version", id: id(6) }], 8).map((r) => r.id), [1, 2, 3, 4, 5, 6, 7].map(id));
});
