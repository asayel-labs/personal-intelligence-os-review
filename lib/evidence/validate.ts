import type { CheckedClaim, CitedRecord, Claim, CitationCheck } from "./types";

/**
 * Layer 1 — deterministic citation integrity. Pure function, no LLM:
 *  - every cited id must exist among records the user can read (RLS) …
 *  - … and be visible at the as-of point (no leakage from the future);
 *  - a quote, when given, must appear verbatim in the cited text (after Unicode NFC and
 *    whitespace normalisation only — no fuzzy matching);
 *  - `fact` requires at least one passing citation with a verbatim quote, otherwise it is
 *    downgraded to `uncertain`; other kinds that lose all citations become `uncertain` too
 *    (except `missing`, which by definition has none);
 *  - a fact whose only valid sources are superseded *now* becomes `outdated`;
 *  - `estimate` and `recommendation` (assistant only) need at least one valid citation even
 *    when the model gave none, and an estimate must state the assumptions it rests on; otherwise
 *    they become `uncertain`, so nothing reasoned is shown without its grounds.
 * Passing this layer never means the cited text supports the claim (that is layer 2).
 */
export function normalizeForQuote(s: string): string {
  return s.normalize("NFC").replace(/\s+/gu, " ").trim();
}

/**
 * A quote that can carry a fact: at least 12 characters or 3 words after normalisation. A one-word
 * or one-letter "quote" appears in almost any text and proves nothing (security review).
 */
export const MIN_FACT_QUOTE_CHARS = 12;
export function meaningfulQuote(q: string): boolean {
  const n = normalizeForQuote(q);
  return n.length >= MIN_FACT_QUOTE_CHARS || n.split(" ").filter(Boolean).length >= 3;
}

export function checkCitation(c: Claim["citations"][number], records: Map<string, CitedRecord>, requireQuote: boolean): CitationCheck {
  const r = records.get(`${c.type}:${c.id}`);
  if (!r) return { ...c, ok: false, failure: "not_found" };
  const record = { title: r.title, memoryId: r.memoryId, sourceId: r.sourceId, supersededNow: r.supersededNow, origin: r.origin, viaProposal: r.viaProposal, sourceTitle: r.sourceTitle, versionNo: r.versionNo, recordedAt: r.recordedAt, validFrom: r.validFrom };
  if (!r.visibleAtAsOf) return { ...c, ok: false, failure: "not_visible_at_as_of", record };
  if (!c.quote || !normalizeForQuote(c.quote)) {
    return requireQuote ? { ...c, ok: false, failure: "missing_quote", record } : { ...c, ok: true, record };
  }
  const ok = normalizeForQuote(r.text).includes(normalizeForQuote(c.quote));
  if (!ok) return { ...c, ok: false, failure: "quote_mismatch", record };
  if (requireQuote && !meaningfulQuote(c.quote)) return { ...c, ok: false, failure: "quote_too_short", record };
  return { ...c, ok: true, record };
}

export function validateClaims(claims: Claim[], records: Map<string, CitedRecord>): CheckedClaim[] {
  return claims.map((claim) => {
    const citations = claim.citations.map((c) => checkCitation(c, records, claim.kind === "fact"));
    const valid = citations.filter((c) => c.ok);
    const out: CheckedClaim = { ...claim, proposedKind: claim.kind, citations };
    if (claim.kind === "missing") return out;
    const grounded = claim.kind === "estimate" || claim.kind === "recommendation";
    if (valid.length === 0) {
      if (claim.kind === "fact" || grounded || claim.citations.length > 0) {
        out.kind = "uncertain";
        out.downgraded = "no_valid_citation";
      }
      return out;
    }
    if (claim.kind === "estimate" && !(claim.assumptions ?? []).some((a) => a.trim())) {
      out.kind = "uncertain";
      out.downgraded = "no_stated_assumption";
      return out;
    }
    if (claim.kind === "fact" && valid.every((c) => c.record?.supersededNow)) {
      out.kind = "outdated";
      out.downgraded = "outdated_source";
    }
    return out;
  });
}

/** Layer 2 outcome applied on top of layer 1: an unsupported claim never stays a fact. */
export function applySupport(claim: CheckedClaim, verdict: "supports" | "partial" | "does_not_support"): CheckedClaim {
  const next = { ...claim, support: verdict };
  if (verdict === "does_not_support" && (claim.kind === "fact" || claim.kind === "outdated")) next.kind = "uncertain";
  if (verdict === "partial" && claim.kind === "fact") next.kind = "inference";
  // An estimate or a recommendation whose cited grounds do not hold is not shown as reasoned.
  if (verdict === "does_not_support" && (claim.kind === "estimate" || claim.kind === "recommendation")) next.kind = "uncertain";
  return next;
}

/** Claims whose conclusion is reasoning added on top of the cited facts. */
export const REASONED_KINDS = new Set(["inference", "estimate", "recommendation"]);

/**
 * The support judge answers two questions per claim: are the facts the claim takes from its
 * citations stated there (`grounds`), and does its conclusion reasonably follow from those facts plus
 * its stated assumptions without contradicting them (`follows`). A fact is judged on its grounds only.
 * A reasoned claim (inference, estimate, advice) is never required to find its conclusion in the
 * sources, but it is not shown as reasoned when its grounds are absent or its logic does not hold.
 */
export function combineVerdict(
  kind: string,
  grounds: "supports" | "partial" | "does_not_support",
  follows: boolean,
): "supports" | "partial" | "does_not_support" {
  if (!REASONED_KINDS.has(kind)) return grounds;
  if (grounds === "does_not_support" || !follows) return "does_not_support";
  return grounds;
}
