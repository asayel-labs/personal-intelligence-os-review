/**
 * The night weave's data: which memories a Dream run touched and which threads it found,
 * laid out on one ring. Pure and deterministic so the binding to proposal state is unit-tested:
 * pending → "proposed" (waits for the person), approved → "approved", rejected or redacted → not drawn,
 * flagged conflicts → "conflict". Stale decisions and gaps are points without threads.
 */
type Titled = { memoryId: string; title: string | null };
type Status = "pending" | "approved" | "rejected";

export type SceneRun = {
  merges: { id: string; status: Status; redacted: boolean; keep: Titled; merge: Titled }[];
  links: { id: string; status: Status; redacted: boolean; from: Titled; to: Titled }[];
  conflicts: { id: string; a: Titled; b: Titled }[];
  stale: Titled[];
  gaps: { goals: Titled[]; projects: Titled[]; people: Titled[] };
};
export type SceneTone = "proposed" | "approved" | "conflict";
export type ScenePoint = { id: string; title: string; mark?: "stale" | "gap"; x: number; y: number };
export type SceneThread = { id: string; tone: SceneTone; merge: boolean; a: ScenePoint; b: ScenePoint; d: string };
export type Scene = { points: ScenePoint[]; threads: SceneThread[]; counts: Record<SceneTone | "stale" | "gap", number> };

export const SCENE = { w: 1000, h: 400, rx: 400, ry: 150, maxPoints: 28 } as const;

const toneOf = (s: Status): SceneTone | null => (s === "pending" ? "proposed" : s === "approved" ? "approved" : null);

export function buildScene(run: SceneRun, rtl: boolean): Scene {
  const nodes = new Map<string, Omit<ScenePoint, "x" | "y">>();
  const add = (m: Titled, mark?: ScenePoint["mark"]) => {
    if (!m.memoryId || !m.title || nodes.has(m.memoryId) || nodes.size >= SCENE.maxPoints) return;
    nodes.set(m.memoryId, { id: m.memoryId, title: m.title, mark });
  };
  const raw: { id: string; tone: SceneTone; merge: boolean; a: string; b: string }[] = [];
  for (const m of run.merges) {
    const tone = toneOf(m.status);
    if (m.redacted || !tone) continue;
    add(m.keep);
    add(m.merge);
    raw.push({ id: m.id, tone, merge: true, a: m.keep.memoryId, b: m.merge.memoryId });
  }
  for (const l of run.links) {
    const tone = toneOf(l.status);
    if (l.redacted || !tone) continue;
    add(l.from);
    add(l.to);
    raw.push({ id: l.id, tone, merge: false, a: l.from.memoryId, b: l.to.memoryId });
  }
  for (const c of run.conflicts) {
    add(c.a);
    add(c.b);
    raw.push({ id: c.id, tone: "conflict", merge: false, a: c.a.memoryId, b: c.b.memoryId });
  }
  for (const s of run.stale) add(s, "stale");
  for (const g of [...run.gaps.goals, ...run.gaps.projects, ...run.gaps.people]) add(g, "gap");

  const cx = SCENE.w / 2;
  const cy = SCENE.h / 2;
  const list = [...nodes.values()];
  // Start at the top and travel in reading direction, so the first finding sits where the eye enters.
  const points = list.map((n, i) => {
    const a = -Math.PI / 2 + (i / list.length) * Math.PI * 2;
    return { ...n, x: round(cx + (rtl ? -1 : 1) * SCENE.rx * Math.cos(a)), y: round(cy + SCENE.ry * Math.sin(a)) };
  });
  const at = new Map(points.map((p) => [p.id, p]));
  const threads: SceneThread[] = [];
  for (const t of raw) {
    const a = at.get(t.a);
    const b = at.get(t.b);
    if (!a || !b || a === b) continue; // a point dropped by the cap, or a self-pair: no thread to draw
    // Threads bow toward the centre of the ring: woven, not wired.
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const qx = round(mx + (cx - mx) * 0.55);
    const qy = round(my + (cy - my) * 0.55);
    threads.push({ id: t.id, tone: t.tone, merge: t.merge, a, b, d: `M${a.x},${a.y} Q${qx},${qy} ${b.x},${b.y}` });
  }
  const counts = { proposed: 0, approved: 0, conflict: 0, stale: 0, gap: 0 };
  for (const t of threads) counts[t.tone]++;
  for (const p of points) if (p.mark) counts[p.mark]++;
  return { points, threads, counts };
}

const round = (n: number) => Math.round(n * 10) / 10;
