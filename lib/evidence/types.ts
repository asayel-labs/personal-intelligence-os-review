import { z } from "zod";
import type { KnowledgeOrigin } from "../supabase/types.ts";

export const CLAIM_KINDS = ["fact", "inference", "assumption", "conflict", "outdated", "missing", "uncertain"] as const;
/**
 * The assistant may also answer what the user asked to have estimated or advised:
 * `estimate` — an approximate value reasoned from cited evidence plus explicitly stated assumptions;
 * `recommendation` — advice or an opinion grounded in cited knowledge. Neither is ever a fact.
 * Council and Dream keep CLAIM_KINDS.
 */
export const ANSWER_KINDS = [...CLAIM_KINDS, "estimate", "recommendation"] as const;
export type ClaimKind = (typeof ANSWER_KINDS)[number];

export const citationSchema = z.object({
  type: z.enum(["version", "chunk"]),
  id: z.string().uuid(),
  quote: z.string().max(600).optional(),
});
const isUuid = (v: unknown) => z.string().uuid().safeParse(v).success;

/**
 * A list of citations from a model. Citations whose id is not even a UUID (an invented reference)
 * are dropped instead of failing the whole answer; layer 1 then treats the claim as unsupported
 * (a fact without a valid citation is downgraded), so nothing invented can stand as evidence.
 */
export const citationList = (max: number) =>
  z.preprocess((v) => {
    if (!Array.isArray(v)) return v;
    // Keep valid references only, each once, in the model's order; beyond `max` they are surplus
    // references to the same evidence pack (the bound keeps answers reviewable), not user data.
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const c of v) {
      if (typeof c !== "object" || c === null || !isUuid((c as { id?: unknown }).id)) continue;
      const key = `${(c as { type?: unknown }).type}:${(c as { id: string }).id}:${(c as { quote?: unknown }).quote ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
    return out.slice(0, max);
  }, z.array(citationSchema).max(max));

export const claimSchema = z.object({
  text: z.string().min(1).max(1200),
  kind: z.enum(CLAIM_KINDS),
  citations: citationList(6),
});
/** An assistant claim: the wider kinds, plus the assumptions an estimate rests on (shown with it). */
export const answerClaimSchema = claimSchema.extend({
  kind: z.enum(ANSWER_KINDS),
  assumptions: z.array(z.string().min(1).max(240)).max(3).nullish(),
});
export type Citation = z.infer<typeof citationSchema>;
export type Claim = Omit<z.infer<typeof claimSchema>, "kind"> & { kind: ClaimKind; assumptions?: string[] | null };

/** A cited record as the database returned it for THIS user (RLS) at THIS as-of point. */
export type CitedRecord = {
  type: "version" | "chunk";
  id: string;
  text: string;
  /** Visible at the requested record time (sys_from ≤ t < sys_to; chunk ingested ≤ t). */
  visibleAtAsOf: boolean;
  /** For versions: superseded in system time *now* (a newer belief exists). */
  supersededNow: boolean;
  memoryId?: string;
  sourceId?: string;
  title?: string;
  /** Provenance, shown beside the quote. Versions only: every version is approved knowledge. */
  origin?: KnowledgeOrigin;
  viaProposal?: boolean;
  /** Versions: the title of the source the knowledge was extracted from, when there is one. */
  sourceTitle?: string;
  /** Versions: which version of the memory the answer used. */
  versionNo?: number;
  /** When this was recorded (versions: sys_from; chunks: the source's ingestion) — never the event date. */
  recordedAt?: string;
  /** Versions: when the knowledge became true in the world (valid time), shown apart from recordedAt. */
  validFrom?: string;
};

export type CitationCheck = Citation & {
  ok: boolean;
  failure?: "not_found" | "not_visible_at_as_of" | "quote_mismatch" | "missing_quote" | "quote_too_short";
  record?: Pick<CitedRecord, "title" | "memoryId" | "sourceId" | "supersededNow" | "origin" | "viaProposal" | "sourceTitle" | "versionNo" | "recordedAt" | "validFrom">;
};

export type CheckedClaim = Omit<Claim, "citations"> & {
  /** Kind the model proposed, kept so a downgrade is visible and auditable. */
  proposedKind: ClaimKind;
  citations: CitationCheck[];
  downgraded?: "no_valid_citation" | "outdated_source" | "no_stated_assumption";
  support?: "supports" | "partial" | "does_not_support" | "unchecked";
};
