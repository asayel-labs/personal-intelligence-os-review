import "server-only";
import { llmConfigured, structured } from "@/lib/ai/llm";
import { MODELS, type UsageKind } from "@/lib/ai/config";
import { nonce, UNTRUSTED_RULES, wrapUntrusted } from "@/lib/ai/untrusted";
import { candidateQuery, exactDuplicates, judgmentSchema, selectFlags, type ConflictFlag, type Judgment } from "./conflict-judge";
import { flagConflict, tryEmbed, versionsByIds, type Ctx } from "./service";
import { aiAllowed, loadFence } from "@/lib/ai/privacy";

/**
 * Conflict detection (ARCHITECTURE §3.4). The cheap path runs after a successful
 * create/update/correct and can never undo or block that write: every failure returns 0.
 * Dream's deep path (lib/dream) calls the same judge over recent versions.
 * Bounded: ≤ 5 candidates, at most one embedding, one model call. Results are detections
 * (`conflicts` rows with status 'open'); nothing is resolved or overwritten.
 */
const MAX_CANDIDATES = 5;
const MAX_PROMPT_CHARS = 6000; // per text; quotes are still verified against the full text

export function detectionOnWriteAvailable(userId: string) {
  return llmConfigured(userId);
}

export type Written = { memoryId: string; versionId: string; title: string; content: string; validFrom?: string; validTo?: string | null };

const SYSTEM = [
  "You compare one newly written memory from a person's private knowledge base with up to five existing memories of the same person.",
  "For each candidate, decide one relation:",
  "- contradicts: the two memories conflict about the same subject in overlapping periods. Also give its kind:",
  "  - logical: both statements cannot be true (two different dates, amounts, scopes, states or facts for the same thing);",
  "  - temporal: two commitments, plans or bookings collide in time (their dates or hours overlap), so both cannot be carried out as stated;",
  "  - decision: a decision, rule or constraint rules out what the other memory plans, commits to, requests or chooses;",
  "  - goal_tension: a choice, plan or commitment works against a goal stated in the other memory for the same period, without making it strictly impossible;",
  "- duplicates: they state the same information;",
  "- refines: the new memory makes the candidate more precise or adds a detail without contradicting it;",
  "- compatible: different subjects, different periods stated in the texts or metadata, an exception or condition stated in the texts that reconciles them, an option or question still undecided (it commits to nothing yet), or simply consistent.",
  "Both memories belong to the same person: an unqualified reference (\"the deadline\", \"the project\", \"the apartment\") refers to the matching specific one in the other memory unless the texts distinguish them.",
  "Do not invent reconciling circumstances that neither text states. Judge only from the texts and the given validity periods.",
  "The kind is none for every relation other than contradicts.",
  "Give one judgment per candidate. Copy the exact span (character for character) from each side that your judgment rests on.",
  "The explanation is one short plain sentence, in the language of the new memory, that says what each side states and why both cannot hold as stated (for example: the first says X, while the second says Y). No jargon: never mention memories, versions, candidates or relation names.",
  UNTRUSTED_RULES,
].join("\n");

const period = (from?: string | null, to?: string | null) => `valid from ${from ? from.slice(0, 10) : "unknown"} ${to ? `until ${to.slice(0, 10)}` : "(open-ended)"}`;

type CandidateOpts = {
  /** Stored embedding of the written version (pgvector text); embedded on the fly when absent. */
  embedding?: string;
  /** Version ids already paired with the written version in `conflicts` (any status): not judged again. */
  exclude?: Set<string>;
};

/** The written version's stored vector: the write already embedded it, so it is not embedded twice. */
async function storedEmbedding(ctx: Ctx, versionId: string): Promise<string | undefined> {
  const { data } = await ctx.db.from("memory_versions").select("embedding").eq("id", versionId).not("embedding", "is", null).maybeSingle();
  return typeof data?.embedding === "string" ? data.embedding : undefined;
}

async function candidates(ctx: Ctx, w: Written, opts: CandidateOpts = {}) {
  const text = `${w.title}\n${w.content}`;
  const embedding = opts.embedding ?? (await storedEmbedding(ctx, w.versionId)) ?? (await tryEmbed(ctx, text, w.memoryId));
  const { data, error } = await ctx.db.rpc("search_knowledge", {
    p_query: candidateQuery(w.title, w.content),
    p_embedding: embedding,
    p_limit: 15,
  });
  if (error) return [];
  const ids: string[] = [];
  const memories = new Set<string>();
  for (const r of data ?? []) {
    if (r.item_type !== "version" || !r.memory_id || r.memory_id === w.memoryId || memories.has(r.memory_id)) continue;
    if (opts.exclude?.has(r.item_id)) continue;
    memories.add(r.memory_id);
    ids.push(r.item_id);
    if (ids.length >= MAX_CANDIDATES) break;
  }
  const rows = await versionsByIds(ctx, ids);
  const byId = new Map(rows.map((v) => [v.id, v]));
  return ids
    .map((id) => byId.get(id))
    .filter((v): v is NonNullable<typeof v> => Boolean(v && v.content && v.title && v.sys_to === null && !v.retracted && !v.redacted_at));
}

export type JudgeResult = { called: boolean; tokens: number; flagged: string[] };
type Candidate = { id: string; title: string | null; content: string | null; valid_from: string; valid_to: string | null };

/**
 * The judge itself: one bounded model call over the written memory and its candidates, then the
 * deterministic gate (selectFlags). Stores nothing; throws AiError on failure. Shared by detection
 * on write, Dream's deep path and the evaluation route (set C), so the measured judge is exactly the
 * one in production.
 */
export async function judgeCandidates(
  ctx: Ctx,
  w: Written,
  found: Candidate[],
  kind: UsageKind = "extraction",
): Promise<{ judgments: Judgment[]; flags: ConflictFlag[]; tokens: number }> {
  const n = nonce();
  const newText = `${w.title}\n${w.content}`;
  const prompt = [
    `New memory (${period(w.validFrom, w.validTo)}):`,
    wrapUntrusted(newText.slice(0, MAX_PROMPT_CHARS), "new", n),
    "",
    ...found.flatMap((c, i) => [
      `Candidate ${i + 1} (${period(c.valid_from, c.valid_to)}):`,
      wrapUntrusted(`${c.title}\n${c.content}`.slice(0, MAX_PROMPT_CHARS), `candidate_${i + 1}`, n),
      "",
    ]),
    `Return exactly one judgment for each of the ${found.length} candidates, numbered as labelled.`,
  ].join("\n");
  const { data, tokensIn, tokensOut } = await structured({
    db: ctx.db,
    userId: ctx.user.id,
    kind,
    model: MODELS.fast,
    system: SYSTEM,
    prompt,
    schema: judgmentSchema,
    maxTokens: 1500,
    // "medium": at "low" the judge missed plain practical conflicts (a December request vs a
    // no-new-projects-in-December decision) as "different subjects".
    effort: "medium",
    timeoutMs: 45_000,
  });
  const flags = selectFlags(
    data.judgments,
    { versionId: w.versionId, text: newText },
    found.map((c) => ({ versionId: c.id, text: `${c.title}\n${c.content}` })),
  );
  return { judgments: data.judgments, flags, tokens: tokensIn + tokensOut };
}

/**
 * Candidate search + judgeCandidates + flag_conflict. Used by the cheap path (on write) and Dream's
 * deep path. Throws on model failure; callers decide how to fail. Makes no call without candidates.
 */
export async function judgeConflicts(
  ctx: Ctx,
  w: Written,
  opts: CandidateOpts & { detectedBy: "on_write" | "dream"; kind: UsageKind },
): Promise<JudgeResult> {
  const found = await candidates(ctx, w, opts);
  if (!found.length) return { called: false, tokens: 0, flagged: [] };
  // Identical texts are duplicates by rule; the model judges only the rest (no call if none is left).
  const exact = exactDuplicates(w, found);
  // In Free Mode the rule-based part still runs; the model part is skipped. Private memories
  // are judged by the rule only: never the written one, never a candidate.
  let rest = exact.rest;
  if (rest.length > 0 && llmConfigured(ctx.user.id)) {
    const fence = await loadFence(ctx.db);
    rest = aiAllowed(fence, { memoryId: w.memoryId, versionId: w.versionId }) ? rest.filter((c) => aiAllowed(fence, { versionId: c.id })) : [];
  }
  const call = rest.length > 0 && llmConfigured(ctx.user.id);
  const judged = call ? await judgeCandidates(ctx, w, rest, opts.kind) : { flags: [], tokens: 0 };
  const flagged: string[] = [];
  for (const f of [...exact.flags, ...judged.flags]) {
    try {
      flagged.push(await flagConflict(ctx, { versionA: w.versionId, versionB: f.versionId, relation: f.relation, kind: f.kind, explanation: f.explanation }, opts.detectedBy));
    } catch {
      // A pair that vanished meanwhile (deleted/redacted) is simply not flagged.
    }
  }
  return { called: call, tokens: judged.tokens, flagged };
}

export async function detectConflictsOnWrite(ctx: Ctx, w: Written): Promise<number> {
  try {
    return (await judgeConflicts(ctx, w, { detectedBy: "on_write", kind: "extraction" })).flagged.length;
  } catch {
    // Detection is best-effort; the write already succeeded. Nothing derived from a failed call is stored.
    return 0;
  }
}
