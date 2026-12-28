/**
 * Pure part of conflict detection on write (ARCHITECTURE §3.4): the model's output schema and
 * the deterministic gate applied to it before anything is flagged. No I/O.
 *
 *  - only `contradicts | duplicates | refines` are flagged; `compatible` is dropped;
 *  - a `contradicts` flag carries its kind (logical | temporal | decision | goal_tension);
 *    any other relation carries none. Only `logical` is presented as a contradiction; the other
 *    kinds are possible conflicts (alerts with their evidence), never confirmed contradictions;
 *  - the candidate index must exist, and each candidate is judged at most once;
 *  - both quoted spans must appear verbatim (NFC + whitespace collapse) in the texts they claim
 *    to quote — a judgment whose quotes cannot be verified is discarded, never flagged;
 *  - the explanation is trimmed and bounded (conflicts.explanation ≤ 2000 chars).
 */
import { z } from "zod";
import { normalizeForQuote } from "../evidence/validate.ts";

export const JUDGE_RELATIONS = ["contradicts", "duplicates", "refines", "compatible"] as const;
export type JudgeRelation = (typeof JUDGE_RELATIONS)[number];
export type FlagRelation = Exclude<JudgeRelation, "compatible">;
export const CONFLICT_KINDS = ["logical", "temporal", "decision", "goal_tension"] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];
/** Kinds shown as possible (practical) conflicts rather than contradictions. */
export const isPracticalKind = (k: ConflictKind | null | undefined) => k === "temporal" || k === "decision" || k === "goal_tension";
/**
 * How an open conflict is presented. Only a `contradicts` flag that is not a practical kind
 * is a contradiction; practical kinds are possible tensions; `refines`/`duplicates` are overlaps —
 * two statements saying (nearly) the same thing, which need tidying, not a verdict.
 */
export type ConflictGroup = "contradiction" | "tension" | "overlap";
export function conflictGroup(relation: string, kind: string | null | undefined): ConflictGroup {
  if (relation !== "contradicts") return "overlap";
  return isPracticalKind(kind as ConflictKind | null | undefined) ? "tension" : "contradiction";
}

/** Structured output requested from the model. Lengths are enforced after parsing, not by the schema. */
export const judgmentSchema = z.object({
  judgments: z.array(
    z.object({
      candidate: z.number().int().describe("Number of the candidate, as given in its label"),
      relation: z.enum(JUDGE_RELATIONS),
      kind: z.enum([...CONFLICT_KINDS, "none"]).describe("For contradicts: logical, temporal, decision or goal_tension. For any other relation: none"),
      explanation: z.string().describe("One sentence, in the language of the new memory"),
      quote_new: z.string().describe("Exact span copied from the new memory that the judgment rests on"),
      quote_candidate: z.string().describe("Exact span copied from the candidate that the judgment rests on"),
    }),
  ),
});
export type Judgment = z.infer<typeof judgmentSchema>["judgments"][number];

export type JudgedText = { versionId: string; text: string };
export type ConflictFlag = { versionId: string; relation: FlagRelation; kind: ConflictKind | null; explanation: string };

const quoted = (quote: string, text: string) => {
  const q = normalizeForQuote(quote);
  return q.length >= 2 && normalizeForQuote(text).includes(q);
};

export function selectFlags(judgments: Judgment[], written: JudgedText, candidates: JudgedText[]): ConflictFlag[] {
  const seen = new Set<number>();
  const out: ConflictFlag[] = [];
  for (const j of judgments) {
    if (j.relation === "compatible") continue;
    const idx = j.candidate - 1; // labels are 1-based
    const candidate = candidates[idx];
    if (!candidate || seen.has(idx)) continue;
    seen.add(idx);
    if (!quoted(j.quote_new, written.text) || !quoted(j.quote_candidate, candidate.text)) continue;
    const explanation = j.explanation.replace(/\s+/gu, " ").trim().slice(0, 600);
    if (!explanation) continue;
    // A contradiction without a usable kind is kept unclassified (null), never guessed.
    const kind = j.relation === "contradicts" && j.kind !== "none" ? j.kind : null;
    out.push({ versionId: candidate.versionId, relation: j.relation, kind, explanation });
  }
  return out;
}

/**
 * Code-first part of the judge: a candidate whose title and content equal the written
 * memory's (NFC + whitespace collapse) is a duplicate by definition, so it is flagged without a
 * model call; only the rest go to the judge. The explanation is fixed text in the new memory's
 * language (Arabic when it contains Arabic letters).
 */
export function exactDuplicates<C extends { id: string; title: string | null; content: string | null }>(
  written: { title: string; content: string },
  candidates: C[],
): { flags: ConflictFlag[]; rest: C[] } {
  const mine = normalizeForQuote(`${written.title}\n${written.content}`);
  const arabic = /[\u0600-\u06FF]/u.test(mine);
  const explanation = arabic ? "النص مطابق حرفيًا لذكرى موجودة." : "The text is identical to an existing memory.";
  const flags: ConflictFlag[] = [];
  const rest: C[] = [];
  for (const c of candidates) {
    if (normalizeForQuote(`${c.title ?? ""}\n${c.content ?? ""}`) === mine) flags.push({ versionId: c.id, relation: "duplicates", kind: null, explanation });
    else rest.push(c);
  }
  return { flags, rest };
}

/**
 * Lexical half of candidate search for `search_knowledge` (websearch syntax, `simple` config):
 * the most distinctive words of the new memory joined with "or", so one shared word is enough
 * to surface a candidate even when embeddings are unavailable. Bounded to 24 terms.
 */
export function candidateQuery(title: string, content: string): string {
  const words = `${title} ${content}`
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const uniq = [...new Set(words)].filter((w) => !STOP.has(w));
  uniq.sort((x, y) => y.length - x.length);
  const terms = uniq.slice(0, 24);
  while (terms.length && terms.join(" or ").length > 1000) terms.pop();
  return terms.join(" or ");
}

// Very small stop list (English + Arabic function words); the ranking does the rest.
const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has", "not", "but", "you", "our", "will",
  "into", "about", "than", "then", "they", "them", "their", "there", "what", "when", "which", "while", "would", "could", "should",
  "التي", "الذي", "الذين", "هذا", "هذه", "ذلك", "تلك", "على", "إلى", "الى", "من", "في", "عن", "مع", "كان", "كانت", "لكن", "أن", "إن",
  "أو", "ثم", "حتى", "عند", "بعد", "قبل", "كل", "غير", "بين", "لم", "لن", "قد", "هو", "هي", "نحن", "أنا",
]);
