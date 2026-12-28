import type { EvidenceRef } from "./protocol.ts";
import { questionTerms } from "./excerpt.ts";

/**
 * Standing context of a council session: the owner's own goals, preferences and beliefs,
 * so every advisor weighs the question against what the owner actually wants and how they decide.
 * Deterministic, no model. Each pick is an ordinary version ref in the frozen snapshot, so it is
 * cited and checked like any other evidence, and nothing is added when the account holds none.
 */
export const STANDING_KINDS = ["goal", "preference", "belief"] as const;
export const STANDING_MAX = 3;
/** Question hits kept ahead of the standing items; with STANDING_MAX they fill the pack of 8. */
export const STANDING_AFTER = 5;

export type StandingCandidate = { memory_id: string; version_id: string; kind: string; title: string; content: string; sys_from: string };

export function pickStanding(known: StandingCandidate[], question: string, exclude: Set<string>, max = STANDING_MAX): EvidenceRef[] {
  const terms = questionTerms(question);
  const overlap = (c: StandingCandidate) => {
    const text = `${c.title} ${c.content}`.toLowerCase();
    return terms.reduce((n, t) => n + (text.includes(t) ? 1 : 0), 0);
  };
  const rank = (k: string) => (STANDING_KINDS as readonly string[]).indexOf(k);
  const picked = known
    .filter((c) => rank(c.kind) >= 0 && !exclude.has(c.version_id))
    .map((c) => ({ c, score: overlap(c) }))
    .sort((a, b) => b.score - a.score || rank(a.c.kind) - rank(b.c.kind) || Date.parse(b.c.sys_from) - Date.parse(a.c.sys_from) || a.c.version_id.localeCompare(b.c.version_id));
  // One of each kind first (a goal, a preference, a belief), then the next best.
  const out: StandingCandidate[] = [];
  for (const k of STANDING_KINDS) {
    const hit = picked.find((p) => p.c.kind === k);
    if (hit && out.length < max) out.push(hit.c);
  }
  for (const p of picked) if (out.length < max && !out.includes(p.c)) out.push(p.c);
  return out.map((c) => ({ type: "version" as const, id: c.version_id }));
}

/** Snapshot order: the best question hits, then the standing context, then the rest, capped. */
export function mergeSnapshot(hits: EvidenceRef[], standing: EvidenceRef[], cap: number): EvidenceRef[] {
  const placed = new Set(standing.map((r) => `${r.type}:${r.id}`));
  const rest = hits.slice(STANDING_AFTER).filter((r) => !placed.has(`${r.type}:${r.id}`));
  return [...hits.slice(0, STANDING_AFTER), ...standing, ...rest].slice(0, cap);
}
