import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutGraph, MAX_ITERATIONS, MAX_NODES, type LayoutEdge } from "../../lib/graph/layout.ts";
import { buildGraph, excerpt, filterGraph, graphCounts, type KnowledgeInput, type LinkInput } from "../../lib/graph/model.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `m${String(i).padStart(3, "0")}`);
const chain = (v: string[]): LayoutEdge[] => v.slice(1).map((id, i) => ({ source: v[i], target: id }));

function assertInBox(r: ReturnType<typeof layoutGraph>, padding = 48) {
  for (const [id, p] of Object.entries(r.positions)) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `finite ${id}`);
    assert.ok(p.x >= padding - 0.05 && p.x <= r.width - padding + 0.05, `x in box ${id}: ${p.x}`);
    assert.ok(p.y >= padding - 0.05 && p.y <= r.height - padding + 0.05, `y in box ${id}: ${p.y}`);
  }
}

test("layout: same input → identical output", () => {
  const v = ids(40);
  const e = [...chain(v), { source: v[0], target: v[20] }, { source: v[5], target: v[33] }];
  assert.deepEqual(layoutGraph(v, e), layoutGraph(v, e));
});

test("layout: independent of node and edge order, edge direction and duplicates", () => {
  const v = ids(25);
  const e = [...chain(v), { source: v[3], target: v[17] }];
  const shuffled = [...v].reverse();
  const flipped = [...e].reverse().map((x) => ({ source: x.target, target: x.source }));
  assert.deepEqual(layoutGraph(v, e).positions, layoutGraph(shuffled, [...flipped, ...flipped]).positions);
  assert.deepEqual(layoutGraph([...v, ...v], e).positions, layoutGraph(v, e).positions);
});

test("layout: empty graph and single node", () => {
  const empty = layoutGraph([], []);
  assert.deepEqual(empty.positions, {});
  assert.equal(empty.iterations, 0);
  const one = layoutGraph(["a"], [{ source: "a", target: "a" }], { width: 800, height: 600 });
  assert.deepEqual(one.positions, { a: { x: 400, y: 300 } });
});

test("layout: disconnected nodes, self loops and unknown endpoints stay finite, distinct and inside the box", () => {
  const v = ids(12);
  const r = layoutGraph(v, [{ source: v[0], target: v[0] }, { source: v[1], target: "ghost" }, { source: v[2], target: v[3] }]);
  assert.equal(Object.keys(r.positions).length, 12);
  assertInBox(r);
  const keys = new Set(Object.values(r.positions).map((p) => `${p.x},${p.y}`));
  assert.equal(keys.size, 12, "no two nodes share a position");
});

test("layout: iterations are bounded and the cap on nodes is enforced", () => {
  const v = ids(10);
  assert.equal(layoutGraph(v, chain(v), { iterations: 1e9 }).iterations, MAX_ITERATIONS);
  assert.equal(layoutGraph(v, chain(v), { iterations: -5 }).iterations, 0);
  assert.equal(layoutGraph(v, chain(v), { iterations: Number.NaN }).iterations, MAX_ITERATIONS);
  assertInBox(layoutGraph(v, chain(v), { iterations: 0 }));
  assert.throws(() => layoutGraph(ids(MAX_NODES + 1), []), RangeError);
});

test("layout: 300 nodes finish quickly, stay in the box, and linked nodes sit closer than average", () => {
  const v = ids(MAX_NODES);
  const e: LayoutEdge[] = [];
  for (let i = 1; i < v.length; i++) if (i % 9 !== 0) e.push({ source: v[i], target: v[(i * 31) % i] });
  const t = performance.now();
  const r = layoutGraph(v, e);
  assert.ok(performance.now() - t < 5000, "bounded time");
  assertInBox(r);
  const d = (a: string, b: string) => Math.hypot(r.positions[a].x - r.positions[b].x, r.positions[a].y - r.positions[b].y);
  const meanEdge = e.reduce((s, x) => s + d(x.source, x.target), 0) / e.length;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < v.length; i += 7) {
    for (let j = i + 1; j < v.length; j += 5) {
      sum += d(v[i], v[j]);
      count++;
    }
  }
  assert.ok(meanEdge < sum / count, `edges (${meanEdge.toFixed(1)}) shorter than random pairs (${(sum / count).toFixed(1)})`);
});

test("layout: invalid sizes fall back to defaults", () => {
  const r = layoutGraph(["a", "b"], [], { width: Number.NaN, height: -1, padding: 1e9 });
  assert.equal(r.width, 1000);
  assert.equal(r.height, 640);
  for (const p of Object.values(r.positions)) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

// ── model ───────────────────────────────────────────────────────────────────
const mem = (id: string, over: Partial<KnowledgeInput> = {}): KnowledgeInput => ({
  memory_id: id,
  kind: "project",
  version_id: `v-${id}`,
  version_no: 1,
  title: `Title ${id}`,
  content: "Some content",
  epistemic_status: "fact",
  valid_from: "2026-01-01T00:00:00.000Z",
  valid_to: null,
  sys_from: "2026-01-01T00:00:00.000Z",
  ...over,
});
const link = (id: string, from: string, to: string, over: Partial<LinkInput> = {}): LinkInput => ({
  link_id: id,
  from_memory_id: from,
  to_memory_id: to,
  relation_type: "relates_to",
  reason: "because",
  classification: "user",
  origin: "user",
  valid_from: "2026-01-01T00:00:00.000Z",
  valid_to: null,
  ...over,
});

test("model: drops edges to invisible memories, self loops and duplicate rows", () => {
  const g = buildGraph(
    [mem("a"), mem("b"), mem("a", { title: "dup" })],
    [link("l1", "a", "b"), link("l1", "a", "b"), link("l2", "a", "zzz"), link("l3", "b", "b")],
  );
  assert.equal(g.total, 2);
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), ["a", "b"]);
  assert.deepEqual(g.edges.map((e) => e.id), ["l1"]);
  assert.equal(g.nodes.find((n) => n.id === "a")?.title, "Title a");
  assert.equal(g.nodes.find((n) => n.id === "a")?.degree, 1);
});

test("model: caps nodes by degree, then recency, and reports the uncapped total", () => {
  const k = [mem("hub"), mem("leaf1"), mem("leaf2"), mem("old", { sys_from: "2025-01-01T00:00:00.000Z" }), mem("new", { sys_from: "2026-06-01T00:00:00.000Z" })];
  const g = buildGraph(k, [link("l1", "hub", "leaf1"), link("l2", "hub", "leaf2")], { max: 4 });
  assert.equal(g.total, 5);
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), ["hub", "leaf1", "leaf2", "new"]);
  assert.equal(g.edges.length, 2);
});

test("model: unknown classification is shown as inferred (never as user-authored)", () => {
  const g = buildGraph([mem("a"), mem("b")], [link("l1", "a", "b", { classification: "mystery" })]);
  assert.equal(g.edges[0].classification, "inferred");
});

test("model: excerpt cuts long content at a word boundary", () => {
  assert.deepEqual(excerpt("  short  "), { text: "short", truncated: false });
  const long = "word ".repeat(400);
  const e = excerpt(long, 100);
  assert.equal(e.truncated, true);
  assert.ok(e.text.length <= 101);
  assert.ok(e.text.endsWith("word…"));
});

test("model: counts and filters by kind and classification", () => {
  const g = buildGraph(
    [mem("a"), mem("b", { kind: "person" }), mem("c", { kind: "skill" })],
    [link("l1", "a", "b"), link("l2", "b", "c", { classification: "extracted" }), link("l3", "a", "c", { classification: "inferred" })],
  );
  const counts = graphCounts(g);
  assert.deepEqual(counts.kinds, { project: 1, person: 1, skill: 1 });
  assert.deepEqual(counts.classes, { user: 1, extracted: 1, inferred: 1 });

  const noPeople = filterGraph(g, new Set(["person"]), new Set());
  assert.deepEqual(noPeople.nodes.map((n) => n.id).sort(), ["a", "c"]);
  assert.deepEqual(noPeople.edges.map((e) => e.id), ["l3"]);

  const noInferred = filterGraph(g, new Set(), new Set(["inferred"]));
  assert.equal(noInferred.nodes.length, 3);
  assert.deepEqual(noInferred.edges.map((e) => e.id), ["l1", "l2"]);
});

test("model: empty knowledge gives an empty graph", () => {
  const g = buildGraph([], [link("l1", "a", "b")]);
  assert.deepEqual(g.nodes, []);
  assert.deepEqual(g.edges, []);
  assert.equal(g.total, 0);
});

test("layout: anchors gather each group in its own region, deterministically", async () => {
  const { REGIONS, anchorOf } = await import("../../lib/graph/regions.ts");
  const kinds = ["goal", "project", "idea", "fact", "person"];
  const ids = Array.from({ length: 60 }, (_, i) => `n${String(i).padStart(2, "0")}`);
  const kindOf = (id: string) => kinds[Number(id.slice(1)) % kinds.length];
  const edges: LayoutEdge[] = ids.slice(1).map((id, i) => ({ source: ids[i], target: id })); // one chain across all groups
  const anchors = Object.fromEntries(ids.map((id) => [id, anchorOf(kindOf(id))]));
  const a = layoutGraph(ids, edges, { width: 1200, height: 760, anchors });
  assert.deepEqual(a, layoutGraph([...ids].reverse(), edges, { width: 1200, height: 760, anchors }), "order-independent");
  assertInBox(a);
  // Each group's centroid lies nearer its own anchor than any other group's anchor.
  for (const k of kinds) {
    const pts = ids.filter((id) => kindOf(id) === k).map((id) => a.positions[id]);
    const c = { x: pts.reduce((s, p) => s + p.x, 0) / pts.length / 1200, y: pts.reduce((s, p) => s + p.y, 0) / pts.length / 760 };
    const own = anchorOf(k);
    const d = (p: { x: number; y: number }) => Math.hypot(p.x - c.x, p.y - c.y);
    for (const r of REGIONS) if (r.anchor !== own) assert.ok(d(own) < d(r.anchor), `${k} sits in its own region`);
  }
});
