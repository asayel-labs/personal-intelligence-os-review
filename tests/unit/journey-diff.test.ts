import { test } from "node:test";
import assert from "node:assert/strict";
import { changedOnly, diffWords } from "../../lib/diff/text.ts";
import { conflictGroup } from "../../lib/memory/conflict-judge.ts";

const join = (segs: { text: string }[]) => segs.map((s) => s.text).join("");

test("changedOnly keeps changed words verbatim on their own side", () => {
  const { before, after } = changedOnly(diffWords("أعمل في الرياض منذ سنتين", "أعمل في جدة منذ سنتين").ops);
  assert.ok(before.some((s) => s.mark === "changed" && s.text.includes("الرياض")));
  assert.ok(after.some((s) => s.mark === "changed" && s.text.includes("جدة")));
  assert.ok(!before.some((s) => s.mark === "changed" && s.text.includes("جدة")));
  assert.ok(!after.some((s) => s.mark === "changed" && s.text.includes("الرياض")));
});

test("changedOnly folds long unchanged stretches into a gap and keeps short context", () => {
  const long = Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ");
  const { after } = changedOnly(diffWords(`${long} old ${long}`, `${long} new ${long}`).ops, 4);
  assert.ok(after.filter((s) => s.mark === "gap").length >= 2);
  const text = join(after);
  assert.ok(text.includes("new"));
  assert.ok(!text.includes("w10 ") && !text.includes("w30 "), "far context is folded");
  assert.ok(text.includes("w39") && text.includes("w0"), "near context on both sides is kept");
});

test("changedOnly on identical text marks nothing as changed", () => {
  const { before, after } = changedOnly(diffWords("نفس النص", "نفس النص").ops);
  assert.ok(![...before, ...after].some((s) => s.mark === "changed"));
});

test("conflictGroup: only non-practical contradictions are contradictions; overlaps are never conflicts", () => {
  assert.equal(conflictGroup("contradicts", "logical"), "contradiction");
  assert.equal(conflictGroup("contradicts", null), "contradiction");
  assert.equal(conflictGroup("contradicts", "goal_tension"), "tension");
  assert.equal(conflictGroup("contradicts", "temporal"), "tension");
  assert.equal(conflictGroup("contradicts", "decision"), "tension");
  assert.equal(conflictGroup("refines", null), "overlap");
  assert.equal(conflictGroup("duplicates", null), "overlap");
});
