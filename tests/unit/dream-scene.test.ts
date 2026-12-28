import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScene, SCENE, type SceneRun } from "../../lib/dream/scene.ts";

const m = (id: string) => ({ memoryId: id, title: `t-${id}` });
const empty: SceneRun = { merges: [], links: [], conflicts: [], stale: [], gaps: { goals: [], projects: [], people: [] } };

test("thread tone follows proposal state: pending → proposed, approved → approved; rejected and redacted are not drawn", () => {
  const s = buildScene(
    {
      ...empty,
      links: [
        { id: "l1", status: "pending", redacted: false, from: m("a"), to: m("b") },
        { id: "l2", status: "approved", redacted: false, from: m("b"), to: m("c") },
        { id: "l3", status: "rejected", redacted: false, from: m("c"), to: m("d") },
        { id: "l4", status: "pending", redacted: true, from: m("d"), to: m("e") },
      ],
      merges: [{ id: "g1", status: "pending", redacted: false, keep: m("a"), merge: m("f") }],
      conflicts: [{ id: "c1", a: m("b"), b: m("f") }],
    },
    true,
  );
  assert.deepEqual(
    s.threads.map((t) => [t.id, t.tone, t.merge]),
    [["g1", "proposed", true], ["l1", "proposed", false], ["l2", "approved", false], ["c1", "conflict", false]],
  );
  assert.deepEqual(s.counts, { proposed: 2, approved: 1, conflict: 1, stale: 0, gap: 0 });
  // memories only reached through rejected/redacted proposals are not on the ring
  assert.deepEqual(s.points.map((p) => p.id).sort(), ["a", "b", "c", "f"]);
});

test("stale decisions and gaps are marked points without threads; untitled (deleted) memories are skipped", () => {
  const s = buildScene({ ...empty, stale: [m("s"), { memoryId: "x", title: null }], gaps: { goals: [m("g")], projects: [], people: [m("s")] } }, false);
  assert.deepEqual(s.points.map((p) => [p.id, p.mark]), [["s", "stale"], ["g", "gap"]]);
  assert.equal(s.threads.length, 0);
});

test("the ring starts at the top and runs in reading direction; RTL mirrors it", () => {
  const run = { ...empty, stale: [m("1"), m("2"), m("3"), m("4")] };
  const ltr = buildScene(run, false).points;
  const rtl = buildScene(run, true).points;
  assert.equal(ltr[0].x, SCENE.w / 2);
  assert.ok(ltr[0].y < SCENE.h / 2);
  assert.ok(ltr[1].x > SCENE.w / 2, "second point to the right in LTR");
  assert.ok(rtl[1].x < SCENE.w / 2, "second point to the left in RTL");
});

test("points are capped; a thread whose ends fell off the cap is not drawn", () => {
  const conflicts = Array.from({ length: SCENE.maxPoints / 2 + 1 }, (_, i) => ({ id: `c${i}`, a: m(`a${i}`), b: m(`b${i}`) }));
  const s = buildScene({ ...empty, conflicts }, true);
  assert.equal(s.points.length, SCENE.maxPoints);
  assert.equal(s.threads.length, SCENE.maxPoints / 2);
  assert.ok(!s.threads.some((t) => t.id === `c${SCENE.maxPoints / 2}`));
});
