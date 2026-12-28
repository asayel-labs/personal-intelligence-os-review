import { test } from "node:test";
import assert from "node:assert/strict";
import { overlaps, placeLabels, type LabelCandidate } from "../../lib/graph/labels.ts";

const c = (id: string, x: number, y: number, priority = 0, extra: Partial<LabelCandidate> = {}): LabelCandidate => ({ id, x, y, gap: 8, w: 80, h: 16, priority, ...extra });

test("labels: no two placed labels overlap, and none covers another node's dot", () => {
  // A dense cluster: 40 points on a tight grid.
  const cands = Array.from({ length: 40 }, (_, i) => c(`n${i}`, (i % 8) * 50, Math.floor(i / 8) * 30, i % 5));
  const dots = cands.map((k) => ({ x: k.x - 6, y: k.y - 6, w: 12, h: 12, owner: k.id }));
  const placed = placeLabels(cands, dots);
  assert.ok(placed.length > 0 && placed.length < cands.length, "some fit, the rest are left for hover");
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) assert.ok(!overlaps(placed[i].box, placed[j].box), `${placed[i].id} vs ${placed[j].id}`);
    for (const d of dots) if (d.owner !== placed[i].id) assert.ok(!overlaps(placed[i].box, d), `${placed[i].id} covers ${d.owner}`);
  }
});

test("labels: priority wins a contested spot; the result does not depend on input order", () => {
  const a = c("a", 0, 0, 1);
  const b = c("b", 10, 0, 5);
  const one = placeLabels([a, b]);
  const two = placeLabels([b, a]);
  assert.deepEqual(one, two);
  assert.equal(one[0].id, "b", "the higher priority is placed first");
  assert.equal(one[0].slot, "below");
  assert.notEqual(one.find((p) => p.id === "a")?.slot, "below", "the other moves to a free slot");
});

test("labels: a forced label (the selection) is always drawn; region names are never covered", () => {
  const region = { x: -100, y: -100, w: 400, h: 400 };
  const placed = placeLabels([c("sel", 0, 0, 0, { force: true }), c("other", 50, 50, 9)], [region]);
  assert.deepEqual(placed.map((p) => p.id), ["sel"]);
});

test("labels: RTL puts the 'after' slot on the left; bounds keep labels inside the view", () => {
  const blocked = [{ x: -5, y: 4, w: 10, h: 40 }, { x: -5, y: -44, w: 10, h: 40 }]; // below and above taken
  const ltr = placeLabels([c("n", 0, 0)], blocked, { dir: 1 })[0];
  const rtl = placeLabels([c("n", 0, 0)], blocked, { dir: -1 })[0];
  assert.equal(ltr.slot, "after");
  assert.ok(ltr.box.x > 0);
  assert.equal(rtl.slot, "after");
  assert.ok(rtl.box.x + rtl.box.w < 0);
  const bounds = { x: 0, y: 0, w: 1000, h: 1000 };
  assert.equal(placeLabels([c("e", 20, 500)], [], { bounds })[0].slot, "after", "centred would cross the left edge");
  assert.equal(placeLabels([c("e", 500, 995)], [], { bounds })[0].slot, "above", "below would cross the bottom");
  assert.equal(placeLabels([c("e", 5, 995)], [], { bounds }).length, 0, "nothing fits: not drawn");
});
