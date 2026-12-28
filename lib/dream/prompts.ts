/**
 * Dream Mode model I/O — pure: output schemas (plain zod, converted to strict JSON Schema by
 * lib/ai/schema.ts), prompt builders, and the deterministic gates applied to model output before
 * anything becomes a proposal. Memory texts are wrapped as untrusted data; the model gets no tools.
 */
import { applySupport } from "../evidence/validate.ts";
import { z } from "zod";
import { UNTRUSTED_RULES, wrapUntrusted } from "../ai/untrusted.ts";
import { dateFacts, utcDay } from "../ai/dates.ts";
import { ADDRESS_HER, NO_INVENTED_LINKS } from "../ai/voice.ts";
import { claimSchema, type CheckedClaim } from "../evidence/types.ts";
import type { RelationType } from "../supabase/types.ts";
import type { CoCitedPair, Pair } from "./plan.ts";

export const PROMPT_VERSION = "dream-v5"; // v5: dates compared in code; v4: recorded fact, inference and possibility kept apart; no invented reasons or relations

/** Relations a Dream may propose. `contradicts` is a conflict (step 3), `supersedes`/`merged_into` are system relations. */
export const DREAM_RELATIONS = [
  "relates_to", "supports", "depends_on", "part_of", "involves", "requires_skill", "advances_goal", "decided_by", "derived_from", "inspired_by",
] as const satisfies readonly RelationType[];
export type DreamRelation = (typeof DREAM_RELATIONS)[number];

// ── Schemas ──────────────────────────────────────────────────────────────────

export const duplicateSchema = z.object({
  judgments: z.array(
    z.object({
      pair: z.number().int().describe("Number of the pair, as given in its label"),
      duplicate: z.boolean().describe("True only if A and B describe the same thing and one should be folded into the other"),
      keep: z.enum(["A", "B"]).describe("Which memory survives the merge (the fuller or more current one)"),
      reason: z.string().describe("One sentence explaining why they are (or are not) the same"),
    }),
  ),
});
export type DuplicateOutput = z.infer<typeof duplicateSchema>;

export const bridgeSchema = z.object({
  bridges: z.array(
    z.object({
      pair: z.number().int().describe("Number of the pair, as given in its label"),
      connect: z.boolean().describe("True only if a specific, explainable relationship exists between A and B"),
      relation_type: z.enum(DREAM_RELATIONS),
      direction: z.enum(["A_to_B", "B_to_A"]).describe("Direction in which the relation reads"),
      reason: z.string().describe("One sentence: why these two belong together"),
    }),
  ),
});
export type BridgeOutput = z.infer<typeof bridgeSchema>;

export const digestSchema = z.object({ claims: z.array(claimSchema).min(1).max(8) });

// ── Prompt items ─────────────────────────────────────────────────────────────

export type PromptMemory = { memoryId: string; versionId: string; kind: string; title: string; content: string };

const ITEM_CHARS = 1200;
const LANG: Record<"ar" | "en", string> = { ar: "Arabic", en: "English" };

const memoryBlock = (m: PromptMemory, label: string, nonce: string) =>
  `${label} (kind: ${m.kind}):\n${wrapUntrusted(`${m.title}\n${m.content}`.slice(0, ITEM_CHARS), label.toLowerCase().replace(/\W+/g, "_"), nonce)}`;

export function duplicatesSystem(locale: "ar" | "en"): string {
  return [
    "You review pairs of memories from one person's private knowledge base that look alike.",
    "For each pair decide whether A and B are duplicates: the same person, project, fact, decision… stated twice.",
    "Two memories about related but different things are NOT duplicates. Prefer duplicate=false when unsure.",
    "If they are duplicates, choose which one to keep: the fuller or more current one.",
    `Give exactly one judgment per pair. Write each reason as one short sentence in ${LANG[locale]}.`,
    UNTRUSTED_RULES,
  ].join("\n");
}

export function duplicatesPrompt(pairs: { a: PromptMemory; b: PromptMemory }[], nonce: string): string {
  return [
    ...pairs.flatMap((p, i) => [`Pair ${i + 1}`, memoryBlock(p.a, `A${i + 1}`, nonce), memoryBlock(p.b, `B${i + 1}`, nonce), ""]),
    `Return one judgment for each of the ${pairs.length} pairs, numbered as labelled.`,
  ].join("\n");
}

export function bridgesSystem(locale: "ar" | "en"): string {
  return [
    "You look for meaningful connections between memories of one person's private knowledge base that are not linked yet.",
    "For each pair decide whether a specific, explainable relationship exists. Surface-level topical overlap is not enough.",
    "Some pairs are labelled 'unexpected': they are only loosely similar and belong to different areas; say connect=true only when you can name the bridge concretely.",
    "Some pairs are labelled 'same source': they come from the same document; connect them only if the document makes them related.",
    "Relation types: relates_to, supports, depends_on, part_of, involves, requires_skill, advances_goal, decided_by, derived_from, inspired_by. Choose the most specific that fits and its direction.",
    NO_INVENTED_LINKS,
    `Write each reason as one sentence in ${LANG[locale]} that names the bridge using only what the two texts say. When the bridge is your own reading, word it as a possibility (Arabic: قد، ربما).`,
    UNTRUSTED_RULES,
  ].join("\n");
}

export type BridgePromptPair = { a: PromptMemory; b: PromptMemory; label: "unexpected" | "same source" };

export function bridgesPrompt(pairs: BridgePromptPair[], nonce: string): string {
  return [
    ...pairs.flatMap((p, i) => [`Pair ${i + 1} (${p.label})`, memoryBlock(p.a, `A${i + 1}`, nonce), memoryBlock(p.b, `B${i + 1}`, nonce), ""]),
    `Return one judgment for each of the ${pairs.length} pairs, numbered as labelled.`,
  ].join("\n");
}

export type FindingLine = string;

export function digestSystem(locale: "ar" | "en"): string {
  return [
    "You write the short closing digest of a 'Dream': an automatic review of one person's knowledge base.",
    "You receive what the review found (proposed merges and links awaiting the user's approval, flagged conflicts, decisions not revisited for a long time, gaps) and the texts of the memories involved, each with an id like version:<uuid>.",
    "Write 3 to 7 short claims about what deserves the user's attention. Do not repeat every finding; connect them where the texts allow it.",
    "Read as one short connected note: the first claim is the most important thing that needs attention and why it matters to the person; each later claim relates to it or adds the next most important thing. In the claim text use plain everyday words and never mention ids, versions, steps, the review or the system itself. This rule is about the wording only: every citation still uses the exact id as given, with its prefix (version:<uuid>).",
    "Keep three things apart; one claim is only one of them:",
    "- fact: what a memory states. Say it plainly and cite it with a quote copied character for character.",
    "- inference: what must follow when cited memories are read together (dates that collide, a decision whose stated reason has passed). Cite every memory it rests on. If a careful reader could accept the memories and still disagree, it is not an inference.",
    "- uncertain: a possibility worth checking. Word it as one (Arabic: قد، ربما، يُحتمل), say in the same sentence what suggests it, and cite that.",
    "Also: conflict (two memories that cannot both hold: cite both), missing (something not recorded: no citation).",
    "When a point needs both what is recorded and what you make of it, write the fact first and then the inference or possibility as the next claim.",
    NO_INVENTED_LINKS,
    "The reasons given in the findings for proposed merges and links were written by a model, not by her: never repeat one as a reason or a fact unless a memory itself says it.",
    "Cite only ids from the list. Never invent ids. Proposals are not yet knowledge: never present a proposed merge or link as true.",
    "Never state numeric confidence, probabilities or percentages.",
    `Write in ${LANG[locale]}.`,
    ADDRESS_HER,
    UNTRUSTED_RULES,
  ].join("\n");
}

/** The same computed dates go to the digest and to its support check. */
export function digestDates(memories: PromptMemory[], today = utcDay(new Date())): string {
  return dateFacts(memories.map((m) => `${m.title}\n${m.content}`.slice(0, ITEM_CHARS)), today);
}

export function digestPrompt(findings: FindingLine[], memories: PromptMemory[], nonce: string, today = utcDay(new Date())): string {
  return [
    digestDates(memories, today),
    "Where a listed date stands is settled: state it plainly, never as a possibility, and never present a passed date as still ahead.",
    "",
    "Findings of this review:",
    wrapUntrusted(findings.join("\n"), "findings", nonce),
    "",
    "Memories involved:",
    ...memories.map((m) => `item version:${m.versionId} (kind: ${m.kind})\n${wrapUntrusted(`${m.title}\n${m.content}`.slice(0, ITEM_CHARS), "memory", nonce)}`),
  ].join("\n");
}

// ── Deterministic gates ──────────────────────────────────────────────────────

/** Added to the support check when it reads a digest. */
export const DIGEST_SUPPORT_RULE =
  "These claims come from an automatic review that must not invent reasons or relations. When a claim says that one thing was based on, caused by, influenced by or done for another, that relation is itself one of its facts: unless the cited text states it, grounds is does_not_support and follows is false. A claim worded only as a possibility (قد، ربما، يُحتمل) is judged on the facts that suggest it.";

/**
 * What the digest may show after both checks: a claim whose sources do not support it is left out, not
 * shown under a softer label, because its text still states the invented reason. An inference
 * supported only in part, or that cites nothing, is shown as a possibility (a fact supported in part is
 * already an inference by then). If nothing survives, everything stays as a
 * possibility rather than an empty digest. An unavailable check changes nothing (support "unchecked").
 */
export function groundDigest(claims: CheckedClaim[]): CheckedClaim[] {
  const possible = (c: CheckedClaim): CheckedClaim => (c.kind === "missing" ? c : { ...c, kind: "uncertain" });
  const kept = claims.filter((c) => c.kind === "missing" || c.support !== "does_not_support");
  if (!kept.some((c) => c.kind !== "missing")) return claims.map(possible);
  return kept.map((c) => (c.kind === "inference" && c.proposedKind === "inference" && (c.support === "partial" || !c.citations.some((x) => x.ok)) ? possible(c) : c));
}

/**
 * On read, layer 1 runs again on what the model proposed; the stored outcome of layer 2 is put back on
 * top, so a claim lowered when it was checked is never shown again as a fact or an inference.
 * What layer 1 finds now (a source replaced since) wins.
 */
export function keepVerdict(fresh: CheckedClaim, stored: Pick<CheckedClaim, "kind" | "support">): CheckedClaim {
  if (fresh.kind === "missing") return fresh;
  if (!stored.support || stored.support === "unchecked") return { ...fresh, support: "unchecked" };
  const next = applySupport(fresh, stored.support);
  return stored.kind === "uncertain" && next.kind !== "outdated" ? { ...next, kind: "uncertain" } : next;
}

const cleanReason = (s: string) => s.replace(/\s+/gu, " ").trim().slice(0, 600);

export type MergeDecision = { keep: string; merge: string; reason: string };

/** Only `duplicate: true` judgments for an existing pair, each pair once, with a non-empty reason. */
export function selectMerges(out: DuplicateOutput, pairs: Pair[]): MergeDecision[] {
  const seen = new Set<number>();
  const res: MergeDecision[] = [];
  for (const j of out.judgments) {
    const p = pairs[j.pair - 1];
    if (!p || seen.has(j.pair)) continue;
    seen.add(j.pair);
    const reason = cleanReason(j.reason);
    if (!j.duplicate || !reason) continue;
    res.push(j.keep === "A" ? { keep: p.a, merge: p.b, reason } : { keep: p.b, merge: p.a, reason });
  }
  return res;
}

export type LinkDecision = { from: string; to: string; relation: DreamRelation; reason: string; origin: "serendipity" | "dream"; sourceId: string | null };

/**
 * Only `connect: true` judgments for an existing pair, each pair once, with a relation Dream may
 * propose and a non-empty reason. Serendipity pairs come first in `pairs`, co-cited pairs after.
 */
export function selectBridges(out: BridgeOutput, pairs: (Pair | CoCitedPair)[]): LinkDecision[] {
  const seen = new Set<number>();
  const res: LinkDecision[] = [];
  for (const j of out.bridges) {
    const p = pairs[j.pair - 1];
    if (!p || seen.has(j.pair)) continue;
    seen.add(j.pair);
    const reason = cleanReason(j.reason);
    if (!j.connect || !reason || !(DREAM_RELATIONS as readonly string[]).includes(j.relation_type)) continue;
    const [from, to] = j.direction === "A_to_B" ? [p.a, p.b] : [p.b, p.a];
    const sourceId = "sourceId" in p ? p.sourceId : null;
    res.push({ from, to, relation: j.relation_type, reason, origin: sourceId ? "dream" : "serendipity", sourceId });
  }
  return res;
}

/** Proposal payloads in exactly the shapes private.apply_proposal reads. */
export function mergePayload(m: MergeDecision) {
  return { keep_memory_id: m.keep, merge_memory_id: m.merge, reason: m.reason };
}

export function linkPayload(l: LinkDecision) {
  return {
    from_memory_id: l.from,
    to_memory_id: l.to,
    relation_type: l.relation,
    reason: l.reason,
    classification: "inferred" as const,
    valid_from: null,
    valid_to: null,
  };
}
