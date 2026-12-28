/**
 * Pure part of answer reuse. An earlier answer is reused, with no model call, only when
 * all of these hold: the same question (NFC, whitespace and letter case normalised), the same
 * as-of point, the very same retrieved evidence ids in the same order (versions and chunks are
 * immutable, so the same ids mean the same texts), no link changed since it was answered, it is
 * not redacted, and every claim that has a valid citation went through the support check.
 * Anything else falls through to a fresh answer. No I/O.
 */
import type { CheckedClaim } from "../evidence/types.ts";

export const REUSE_LOOKBACK_MESSAGES = 100;

/** Answers stored before the current answer rules (no filler, wider analysis routing; : dates compared in code) are not reused.
 *  Set after the release time, so no answer from the earlier build is served again; moved again at release
 *  if the release comes later. */
export const ANSWER_RULES_SINCE = "2026-12-24T00:00:00Z";

export function normQuestion(q: string): string {
  return q.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
}

type Ref = { type: string; id: string };

export function sameRetrieval(stored: unknown, current: Ref[]): boolean {
  if (!Array.isArray(stored) || stored.length !== current.length || current.length === 0) return false;
  return stored.every((r, i) => r && typeof r === "object" && (r as Ref).type === current[i].type && (r as Ref).id === current[i].id);
}

export function sameAsOf(conv: { as_of_sys: string | null; as_of_valid: string | null }, asOf: { sys?: string | null; valid?: string | null }): boolean {
  const t = (v: string | null | undefined) => (v ? Date.parse(v) : null);
  return t(conv.as_of_sys) === t(asOf.sys) && t(conv.as_of_valid) === t(asOf.valid);
}

/** Stored claims are reusable only if complete: non-empty, and fully support-checked. */
export function reusableClaims(raw: unknown): CheckedClaim[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const claims = raw as CheckedClaim[];
  for (const c of claims) {
    if (!c || typeof c.text !== "string" || !Array.isArray(c.citations)) return null;
    if (c.kind !== "missing" && c.citations.some((x) => x.ok) && (!c.support || c.support === "unchecked")) return null;
  }
  return claims;
}
