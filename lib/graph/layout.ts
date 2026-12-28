/**
 * Deterministic force-directed layout for the Living Brain.
 *
 * Pure module: no DOM, no randomness, no dependencies. The same graph always gets the same
 * picture, whatever order its nodes and edges arrive in (ids are sorted, edges are deduplicated
 * and sorted before any arithmetic). Fruchterman–Reingold with linear cooling, a pull toward the
 * centre that keeps disconnected components on screen, and a hard cap on iterations.
 * Cost: O(iterations · n²) — with n ≤ 300 and ≤ 300 iterations it runs once per request on the server.
 *
 * Loadable by Node's type stripping (no enums, namespaces or parameter properties).
 */
export const MAX_NODES = 300;
export const MAX_ITERATIONS = 300;

export type LayoutEdge = { source: string; target: string };
export type LayoutOptions = {
  width?: number;
  height?: number;
  /** Empty margin kept around the drawing (room for labels). */
  padding?: number;
  /** Simulation steps; clamped to [0, MAX_ITERATIONS]. */
  iterations?: number;
  /** Longest on-screen length (px) of the ideal edge; keeps tiny graphs from stretching edge to edge. */
  maxEdge?: number;
  /**
   * Optional home of each node in the unit box (0..1 on both axes). Gravity then pulls a node toward
   * its anchor instead of the centre, so groups (kinds of knowledge) settle in their own region.
   */
  anchors?: Readonly<Record<string, Point>>;
};
export type Point = { x: number; y: number };
export type LayoutResult = { width: number; height: number; iterations: number; positions: Record<string, Point> };

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const GRAVITY = 2;
const MIN_D2 = 1e-4;

function finiteOr(v: number | undefined, fallback: number, min: number) {
  return typeof v === "number" && Number.isFinite(v) && v >= min ? v : fallback;
}

const round = (v: number) => Math.round(v * 10) / 10;

export function layoutGraph(nodeIds: readonly string[], edges: readonly LayoutEdge[], options: LayoutOptions = {}): LayoutResult {
  const width = finiteOr(options.width, 1000, 1);
  const height = finiteOr(options.height, 640, 1);
  const padding = Math.min(finiteOr(options.padding, 48, 0), Math.min(width, height) / 2 - 0.5);
  const maxEdge = finiteOr(options.maxEdge, 240, 1);

  const ids = [...new Set(nodeIds)].sort();
  const n = ids.length;
  if (n > MAX_NODES) throw new RangeError(`layoutGraph: at most ${MAX_NODES} nodes, got ${n}`);
  const positions: Record<string, Point> = {};
  const cx = width / 2;
  const cy = height / 2;
  if (n === 0) return { width, height, iterations: 0, positions };
  if (n === 1) {
    positions[ids[0]] = { x: round(cx), y: round(cy) };
    return { width, height, iterations: 0, positions };
  }

  // Undirected, deduplicated, sorted edge list in index space (summation order must not depend on input order).
  const index = new Map(ids.map((id, i) => [id, i] as const));
  const keys = new Set<number>();
  for (const e of edges) {
    const a = index.get(e.source);
    const b = index.get(e.target);
    if (a === undefined || b === undefined || a === b) continue;
    keys.add(a < b ? a * n + b : b * n + a);
  }
  const pairs = [...keys].sort((p, q) => p - q).map((k) => [Math.floor(k / n), k % n] as const);
  const adjacency: number[][] = ids.map(() => []);
  for (const [a, b] of pairs) {
    adjacency[a].push(b);
    adjacency[b].push(a);
  }

  // Initial placement: components breadth-first (largest first) along a sunflower spiral,
  // so neighbours start close together and the simulation converges in few steps.
  const seen = new Uint8Array(n);
  const components: number[][] = [];
  for (let start = 0; start < n; start++) {
    if (seen[start]) continue;
    const comp = [start];
    seen[start] = 1;
    for (let h = 0; h < comp.length; h++) {
      for (const next of adjacency[comp[h]]) {
        if (!seen[next]) {
          seen[next] = 1;
          comp.push(next);
        }
      }
    }
    components.push(comp);
  }
  components.sort((p, q) => q.length - p.length || p[0] - q[0]);
  const order = components.flat();

  const area = width * height;
  const k = Math.sqrt(area / n); // ideal edge length in simulation units
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  order.forEach((node, i) => {
    const r = 0.5 * k * Math.sqrt(i + 0.5);
    x[node] = r * Math.cos(i * GOLDEN_ANGLE);
    y[node] = r * Math.sin(i * GOLDEN_ANGLE);
  });

  const iterations = Math.floor(Math.min(Math.max(finiteOr(options.iterations, MAX_ITERATIONS, -Infinity), 0), MAX_ITERATIONS));
  const k2 = k * k;
  const t0 = Math.min(width, height) / 8;
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  const gx = GRAVITY * Math.sqrt(Math.min(1, height / width));
  const gy = GRAVITY * Math.sqrt(Math.min(1, width / height));
  // Anchors in simulation units: the drawing spans about k·√n, laid over the box's aspect.
  const span = k * Math.sqrt(n) * 1.15;
  const ax = new Float64Array(n);
  const ay = new Float64Array(n);
  const anchored = options.anchors !== undefined;
  if (anchored) {
    for (let i = 0; i < n; i++) {
      const a = options.anchors![ids[i]];
      const ux = a && Number.isFinite(a.x) ? Math.min(1, Math.max(0, a.x)) : 0.5;
      const uy = a && Number.isFinite(a.y) ? Math.min(1, Math.max(0, a.y)) : 0.5;
      ax[i] = (ux - 0.5) * span;
      ay[i] = (uy - 0.5) * span * (height / width);
    }
  }

  for (let it = 0; it < iterations; it++) {
    const temperature = t0 * (1 - it / iterations);
    dx.fill(0);
    dy.fill(0);
    // Repulsion between every pair: |F| = k² / d.
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let ddx = x[i] - x[j];
        let ddy = y[i] - y[j];
        let d2 = ddx * ddx + ddy * ddy;
        if (d2 < MIN_D2) {
          // Coincident points: separate along a direction derived from the pair, not from chance.
          const angle = (i * n + j) * GOLDEN_ANGLE;
          ddx = Math.cos(angle) * 0.01;
          ddy = Math.sin(angle) * 0.01;
          d2 = MIN_D2;
        }
        const f = k2 / d2;
        dx[i] += ddx * f;
        dy[i] += ddy * f;
        dx[j] -= ddx * f;
        dy[j] -= ddy * f;
      }
    }
    // Attraction along edges: |F| = d² / k.
    for (const [i, j] of pairs) {
      const ddx = x[i] - x[j];
      const ddy = y[i] - y[j];
      const f = Math.sqrt(ddx * ddx + ddy * ddy) / k;
      dx[i] -= ddx * f;
      dy[i] -= ddy * f;
      dx[j] += ddx * f;
      dy[j] += ddy * f;
    }
    // Gravity toward the centre (weaker along the longer side, so the drawing fills the box),
    // then move each node by at most the current temperature.
    for (let i = 0; i < n; i++) {
      dx[i] -= (x[i] - ax[i]) * gx * (anchored ? 8 : 1);
      dy[i] -= (y[i] - ay[i]) * gy * (anchored ? 8 : 1);
      const len = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]);
      if (len > 0 && Number.isFinite(len)) {
        const s = Math.min(len, temperature) / len;
        x[i] += dx[i] * s;
        y[i] += dy[i] * s;
      }
    }
  }

  // Fit into the box (uniform scale, centred). Non-finite values cannot occur with the guards
  // above, but a broken frame must never reach the client, so they fall back to the centre.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) {
      x[i] = 0;
      y[i] = 0;
    }
    minX = Math.min(minX, x[i]);
    maxX = Math.max(maxX, x[i]);
    minY = Math.min(minY, y[i]);
    maxY = Math.max(maxY, y[i]);
  }
  const innerW = width - 2 * padding;
  const innerH = height - 2 * padding;
  let scale = maxEdge / k;
  let midX = (minX + maxX) / 2;
  let midY = (minY + maxY) / 2;
  if (anchored) {
    // Anchors are positions in the box: keep the simulation origin at the box centre (no re-centring
    // on the drawing's bounding box, which would slide every region toward the middle).
    // and no edge-length cap: a small graph still spreads over its regions.
    const reachX = Math.max(-minX, maxX);
    const reachY = Math.max(-minY, maxY);
    scale = Infinity;
    if (reachX > 0) scale = Math.min(scale, innerW / 2 / reachX);
    if (reachY > 0) scale = Math.min(scale, innerH / 2 / reachY);
    if (!Number.isFinite(scale)) scale = 1;
    midX = 0;
    midY = 0;
  } else {
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    if (spanX > 0) scale = Math.min(scale, innerW / spanX);
    if (spanY > 0) scale = Math.min(scale, innerH / spanY);
  }
  for (let i = 0; i < n; i++) {
    positions[ids[i]] = { x: round(cx + (x[i] - midX) * scale), y: round(cy + (y[i] - midY) * scale) };
  }
  return { width, height, iterations, positions };
}
