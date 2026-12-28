import { test } from "node:test";
import assert from "node:assert/strict";
import { AISLE, layout, MAX_SHEETS, R_NOW, R_PAST, walkPath } from "../../components/home/walk.ts";

const day = (d: number) => new Date(Date.UTC(2026, 0, 1) + d * 86_400_000).toISOString();
const items = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, kind: ["goal", "project", "idea", "fact", "person"][i % 5], title: `t${i}`, recordedAt: day(i * 4) }));
const now = Date.parse(day(160));

test("one sheet per item, newest nearest the present, none in the aisle", () => {
  const l = layout(items, [], now);
  assert.equal(l.sheets.length, 40);
  const r = (id: string) => Math.hypot(l.sheets.find((s) => s.id === id)!.x, l.sheets.find((s) => s.id === id)!.z);
  assert.ok(r("m39") < r("m0"));
  for (const s of l.sheets) {
    const d = Math.hypot(s.x, s.z);
    assert.ok(d > R_NOW - 0.3 && d < R_PAST + 0.3);
    const a = Math.atan2(s.z, s.x);
    const off = Math.abs(Math.atan2(Math.sin(a - AISLE), Math.cos(a - AISLE)));
    assert.ok(off > 0.2, `sheet ${s.id} stands in the aisle`);
  }
});

test("threads only for real links between placed sheets, no duplicates or self links", () => {
  const l = layout(items, [{ from: "m1", to: "m2" }, { from: "m2", to: "m1" }, { from: "m3", to: "m3" }, { from: "m4", to: "ghost" }], now);
  assert.equal(l.threads.length, 1);
});

test("rings mark month boundaries, at most five; capped sheet count", () => {
  const l = layout(items, [], now);
  assert.ok(l.rings.length > 0 && l.rings.length <= 5);
  for (const g of l.rings) assert.ok(g.r > R_NOW && g.r < R_PAST);
  const many = Array.from({ length: MAX_SHEETS + 20 }, (_, i) => ({ ...items[0], id: `x${i}` }));
  assert.equal(layout(many, [], now).sheets.length, MAX_SHEETS);
  assert.deepEqual(layout([], [], now), { sheets: [], threads: [], rings: [], sectors: [] });
});

test("the way in runs from beyond the past to the present", () => {
  const a = walkPath(0);
  const b = walkPath(1);
  assert.ok(Math.hypot(a.x, a.z) > R_PAST);
  assert.ok(Math.hypot(b.x, b.z) < R_NOW);
});
