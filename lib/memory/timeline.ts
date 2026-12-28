/**
 * Pure helpers for reading a memory's history and the global change feed (no I/O).
 * Importable by Node strip-only TS (type-only imports, no enums).
 */
import type { ChangeType, HistoryRow, KnowledgeOrigin } from "../supabase/types";

/** UTC calendar day of an instant — the same day boundary the time-travel URL uses. */
export function dayKey(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

/** Groups items (already ordered) by the UTC day of `sys_from`, keeping the order. */
export function groupByDay<T extends { sys_from: string }>(items: T[]): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const day = dayKey(item.sys_from);
    const last = out[out.length - 1];
    if (last?.day === day) last.items.push(item);
    else out.push({ day, items: [item] });
  }
  return out;
}

/** Who put this version in the brain. */
export type Provenance = "user" | "approved_proposal" | "system";

export function provenanceOf(row: { change_type: ChangeType; proposal_id?: string | null; origin: KnowledgeOrigin }): Provenance {
  if (row.change_type === "carry") return "system";
  // An answer in «ما لم أعرفه بعد» is the owner's own words, even though it passed through review.
  if (row.proposal_id && row.origin !== "blind_spot") return "approved_proposal";
  return "user";
}

/** Versions believed right now: open in system time, not withdrawn, not redacted; ordered by valid time. */
export function currentVersions<T extends Pick<HistoryRow, "sys_to" | "retracted" | "redacted_at" | "valid_from">>(history: T[]): T[] {
  return history
    .filter((v) => v.sys_to === null && !v.retracted && v.redacted_at === null)
    .sort((x, y) => Date.parse(x.valid_from) - Date.parse(y.valid_from));
}

/** The optimistic-concurrency token for record_change (highest version number so far). */
export function latestVersionNo(history: Pick<HistoryRow, "version_no">[]): number {
  return history.reduce((n, v) => Math.max(n, v.version_no), 0);
}

/**
 * For every closed version, the user-visible change that closed it: the non-carry version
 * written at the same system instant (one write = one timestamp, see the temporal migration).
 */
export function closedBy<T extends Pick<HistoryRow, "version_id" | "version_no" | "change_type" | "sys_from" | "sys_to">>(history: T[]): Map<string, T> {
  const byInstant = new Map<number, T>();
  for (const v of history) {
    if (v.change_type === "carry") continue;
    const t = Date.parse(v.sys_from);
    const prev = byInstant.get(t);
    if (!prev || v.version_no > prev.version_no) byInstant.set(t, v);
  }
  const out = new Map<string, T>();
  for (const v of history) {
    if (v.sys_to === null) continue;
    const closer = byInstant.get(Date.parse(v.sys_to));
    if (closer && closer.version_id !== v.version_id) out.set(v.version_id, closer);
  }
  return out;
}

/**
 * The version of one memory that `knowledge_at(sys, valid)` would return, computed over its
 * history with the same predicate (used to highlight "what you saw then" on the memory page).
 * Missing sys = now; missing valid = sys.
 */
export function visibleAt<T extends Pick<HistoryRow, "sys_from" | "sys_to" | "valid_from" | "valid_to" | "retracted" | "redacted_at">>(
  history: T[],
  asOf: { sys?: string; valid?: string },
  now: string,
): T | null {
  const s = Date.parse(asOf.sys ?? now);
  const v = Date.parse(asOf.valid ?? asOf.sys ?? now);
  const within = (from: string, to: string | null, t: number) => Date.parse(from) <= t && (to === null || t < Date.parse(to));
  return history.find((h) => !h.retracted && h.redacted_at === null && within(h.sys_from, h.sys_to, s) && within(h.valid_from, h.valid_to, v)) ?? null;
}

/** Latest known title (redacted and retraction rows carry none). */
export function latestTitle(history: Pick<HistoryRow, "title" | "version_no">[]): string | null {
  let best: { title: string | null; version_no: number } | null = null;
  for (const v of history) if (v.title && (!best || v.version_no > best.version_no)) best = v;
  return best?.title ?? null;
}

/**
 * Default pair for the version diff: `b` = the requested version (or the latest non-carry version
 * that still has content), `a` = the closest earlier non-carry version with content.
 * Returns version numbers; null when there is nothing to compare.
 */
export function defaultComparePair(
  history: Pick<HistoryRow, "version_no" | "content" | "change_type">[],
  requested?: { a?: number; b?: number },
): { a: number; b: number } | null {
  const comparable = history.filter((v) => v.content !== null).sort((x, y) => x.version_no - y.version_no);
  const has = (n: number | undefined): n is number => n !== undefined && comparable.some((v) => v.version_no === n);
  const meaningful = comparable.filter((v) => v.change_type !== "carry");
  const rb = requested?.b;
  const ra = requested?.a;
  const b = has(rb) ? rb : meaningful.at(-1)?.version_no;
  if (b === undefined) return null;
  if (has(ra) && ra !== b) return { a: ra, b };
  const a = meaningful.filter((v) => v.version_no < b).at(-1)?.version_no;
  return a === undefined ? null : { a, b };
}
