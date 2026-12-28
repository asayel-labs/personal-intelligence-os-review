import { z } from "zod";
import { sentences } from "../council/result.ts";
import { answerClaimSchema } from "../evidence/types.ts";

// Structured outputs of the assistant (pure module: shared with tests).
export const answerSchema = z.object({ claims: z.array(answerClaimSchema).min(1).max(10) });

/**
 * What the model returns: it cites evidence items by their short handle in the pack ("E3"), not by
 * UUID, which cost tokens on the way in and out. Code maps each handle back to the item's real reference
 * (`resolveHandles`); a handle that names no item in the pack is dropped, so nothing outside the pack can
 * be cited and layer 1 then checks the result exactly as before.
 */
const handleCitations = z.preprocess((v) => {
  if (!Array.isArray(v)) return v;
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const c of v) {
    if (typeof c !== "object" || c === null || typeof (c as { ref?: unknown }).ref !== "string") continue;
    const key = `${(c as { ref: string }).ref}:${(c as { quote?: unknown }).quote ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out.slice(0, 6);
}, z.array(z.object({ ref: z.string().max(12), quote: z.string().max(600).optional() })).max(6));
export const answerModelSchema = z.object({
  claims: z.array(answerClaimSchema.extend({ citations: handleCitations })).min(1).max(10),
});
export type ModelClaim = z.infer<typeof answerModelSchema>["claims"][number];

export const handleOf = (index: number) => `E${index + 1}`;

/** Handles back to references; unknown handles are dropped (the model cannot widen the pack). */
export function resolveHandles<R extends { type: "version" | "chunk"; id: string }>(claims: ModelClaim[], refs: readonly R[]) {
  const byHandle = new Map(refs.map((r, i) => [handleOf(i), r]));
  return claims.map(({ citations, ...c }) => ({
    ...c,
    citations: citations.flatMap((x) => {
      const r = byHandle.get(x.ref.trim().toUpperCase());
      return r ? [{ type: r.type, id: r.id, ...(x.quote ? { quote: x.quote } : {}) }] : [];
    }),
  }));
}
/** An answer that only says "not recorded" is one sentence: what follows it is filler. */
export function trimAbstention<C extends { kind: string; text: string }>(claims: C[]): C[] {
  if (!claims.length || claims.some((c) => c.kind !== "missing")) return claims;
  return [{ ...claims[0], text: sentences(claims[0].text)[0] ?? claims[0].text }];
}

// The judge says whether the claim's facts are in its sources (`grounds`) and, separately,
// whether its conclusion follows from them and its stated assumptions (`follows`); code combines both.
export const supportSchema = z.object({
  verdicts: z.array(z.object({
    claim: z.number().int().min(0),
    grounds: z.enum(["supports", "partial", "does_not_support"]),
    follows: z.boolean(),
  })),
});

