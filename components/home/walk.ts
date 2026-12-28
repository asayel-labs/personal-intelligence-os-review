// Layout of the home scene (pure; no three.js, loadable by Node's type stripping for tests).
// The mind as a place one can walk into: every sheet of paper is one piece of the account's current
// knowledge, every thread one of its links, every ring on the floor a layer of time. Nothing here is
// invented: no item, link or date exists in the layout that is not in the data passed in.
import { REGIONS, regionOf, type RegionId } from "../../lib/graph/regions.ts";

export type WalkItem = { id: string; kind: string; title: string; recordedAt: string };
export type WalkLink = { from: string; to: string };
export type Sheet = { id: string; region: RegionId; x: number; y: number; z: number; yaw: number; age: number; recent: boolean };
export type Ring = { r: number; at: string };
export type Layout = { sheets: Sheet[]; threads: [number, number][]; rings: Ring[]; sectors: { region: RegionId; angle: number; count: number }[] };

/** Inner and outer radius of the knowledge (metres): the present sits at the centre, the past outside. */
export const R_NOW = 1.7;
export const R_PAST = 7.2;
/** The aisle — the way in, from the oldest layer to the present — runs along -Z; no sheet stands in it. */
export const AISLE = -Math.PI / 2;
const AISLE_HALF = 0.32;
export const MAX_SHEETS = 160;
const RECENT_MS = 14 * 86_400_000;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10_000) / 10_000;
}

/**
 * Sheets by region (a sector each, around the room) and by time (newest nearest the centre). The
 * age is a rank, so a burst of imports does not leave the rest of the room empty. Ties in time keep a
 * stable order by id. Only the newest MAX_SHEETS are placed; the rest stay in the Living Brain.
 */
export function layout(items: WalkItem[], links: WalkLink[], nowMs: number): Layout {
  const sorted = [...items].sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt) || a.id.localeCompare(b.id)).slice(0, MAX_SHEETS);
  const n = sorted.length;
  const span = 2 * Math.PI - 2 * AISLE_HALF;
  const used = REGIONS.filter((r) => sorted.some((i) => regionOf(i.kind) === r.id));
  const width = used.length ? span / used.length : span;
  const sectors = used.map((r, k) => ({ region: r.id, angle: AISLE + AISLE_HALF + width * (k + 0.5), count: sorted.filter((i) => regionOf(i.kind) === r.id).length }));
  const perRegion = new Map<RegionId, number>();
  const sheets: Sheet[] = sorted.map((it, rank) => {
    const region = regionOf(it.kind);
    const sector = sectors.find((s) => s.region === region)!;
    const k = perRegion.get(region) ?? 0;
    perRegion.set(region, k + 1);
    const age = n > 1 ? rank / (n - 1) : 0;
    // Golden-ratio spread across the sector (with a margin), so neighbours in time do not stack.
    const across = (((k * 0.618033) % 1) - 0.5) * width * 0.78;
    const angle = sector.angle + across;
    const r = R_NOW + (R_PAST - R_NOW) * age + (hash(it.id) - 0.5) * 0.35;
    return {
      id: it.id,
      region,
      x: Math.cos(angle) * r,
      z: Math.sin(angle) * r,
      y: 0.8 + hash(`${it.id}y`) * 0.85,
      yaw: Math.atan2(-Math.cos(angle), -Math.sin(angle)), // faces the centre
      age,
      recent: nowMs - Date.parse(it.recordedAt) < RECENT_MS,
    };
  });
  const at = new Map(sheets.map((s, i) => [s.id, i]));
  const seen = new Set<string>();
  const threads: [number, number][] = [];
  for (const l of links) {
    const a = at.get(l.from);
    const b = at.get(l.to);
    if (a == null || b == null || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    threads.push([a, b]);
  }
  return { sheets, threads, rings: rings(sorted), sectors };
}

/** Floor rings at month boundaries (at most five, spread across the room), each at the radius where that month begins. */
function rings(sorted: WalkItem[]): Ring[] {
  const n = sorted.length;
  if (n < 2) return [];
  const out: Ring[] = [];
  let prev = sorted[0].recordedAt.slice(0, 7);
  for (let rank = 1; rank < n; rank++) {
    const month = sorted[rank].recordedAt.slice(0, 7);
    if (month === prev) continue;
    // The boundary sits between the last sheet of the newer month and the first of the older one.
    out.push({ r: R_NOW + (R_PAST - R_NOW) * ((rank - 0.5) / (n - 1)), at: sorted[rank - 1].recordedAt });
    prev = month;
  }
  if (out.length <= 5) return out;
  const step = (out.length - 1) / 4;
  return [0, 1, 2, 3, 4].map((k) => out[Math.round(k * step)]);
}

/** The way in: from beyond the oldest layer, along the aisle, to the present at the centre. */
export function walkPath(t: number): { x: number; z: number; heading: number } {
  const u = Math.min(1, Math.max(0, t));
  // A quadratic curve with a gentle bend: start (0, -R_PAST-1), bend (0.9, -R_PAST/2), end (0, -0.2).
  const p0 = { x: 0, z: -(R_PAST + 1.1) };
  const p1 = { x: 0.9, z: -R_PAST / 2 };
  const p2 = { x: 0, z: -0.2 };
  const m = 1 - u;
  const x = m * m * p0.x + 2 * m * u * p1.x + u * u * p2.x;
  const z = m * m * p0.z + 2 * m * u * p1.z + u * u * p2.z;
  const dx = 2 * m * (p1.x - p0.x) + 2 * u * (p2.x - p1.x);
  const dz = 2 * m * (p1.z - p0.z) + 2 * u * (p2.z - p1.z);
  return { x, z, heading: Math.atan2(dx, dz) };
}

/** Length of the way in (metres), for a natural walking pace. */
export function walkLength(): number {
  let len = 0;
  let prev = walkPath(0);
  for (let i = 1; i <= 64; i++) {
    const p = walkPath(i / 64);
    len += Math.hypot(p.x - prev.x, p.z - prev.z);
    prev = p;
  }
  return len;
}
