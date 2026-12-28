import "server-only";
import { aiAllowed, loadFence } from "@/lib/ai/privacy";
import type { Ctx } from "@/lib/memory/service";
import { llmConfigured, structured } from "@/lib/ai/llm";
import { MODELS } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { nonce } from "@/lib/ai/untrusted";
import { search } from "@/lib/retrieval/search";
import type { Json } from "@/lib/supabase/types";
import {
  extractionSchema, linkPayload, memoryPayload, verifyExtraction,
  type ChunkRef, type DropCounts, type DroppedItem, type ExistingRef, type ExtractionOutput,
} from "./candidates";
import { EXTRACT_CHUNK_CAP, INGEST_LIMITS } from "./limits";
import { EXTRACTION_SYSTEM, SELF_INTRO_NOTE, buildExtractionPrompt } from "./prompt";

export type ExtractResult =
  | { ok: true; batchId: string; proposals: number; dropped: DropCounts; droppedItems: DroppedItem[]; analysedChunks: number; totalChunks: number }
  | { ok: false; batchId?: string; error: "unavailable" | "already_extracted" | "not_found" | "no_chunks" | "rate_limited" | "ai_failed" | "db" };

/** Existing current memories related to the source, offered as link targets (hybrid search, as of now). */
async function existingTargets(ctx: Ctx, query: string): Promise<ExistingRef[]> {
  try {
    const { items } = await search(ctx, query.slice(0, 1000), {}, { limit: 30, expand: false, forAi: true });
    const seen = new Set<string>();
    const out: ExistingRef[] = [];
    for (const i of items) {
      if (!i.memoryId || seen.has(i.memoryId) || !i.title) continue;
      seen.add(i.memoryId);
      out.push({ ref: `e${out.length + 1}`, memoryId: i.memoryId, title: i.title.slice(0, 200) });
      if (out.length >= INGEST_LIMITS.existingMemories) break;
    }
    return out;
  } catch {
    return []; // link suggestions to existing memories are optional; extraction still runs
  }
}

/**
 * AI extraction for one stored source (only when the AI provider is configured). Bounded: the first
 * EXTRACT_CHUNK_CAP chunks, split into ≤ 3 calls of ≤ 8 chunks that run in parallel, Haiku-class
 * model, no tools, every chunk wrapped as untrusted data. All calls must succeed (fail closed:
 * nothing partial is stored). Verified candidates become ONE review batch of proposals whose
 * evidence rows carry the verified quotes; the database copies that evidence to the knowledge it
 * creates on approval. `focus: "self_intro"` (onboarding step 1) adds a fixed instruction to propose
 * a person memory for the user and their skills; verification of candidates is unchanged.
 */
export async function extractSource(ctx: Ctx, sourceId: string, opts: { focus?: "self_intro" } = {}): Promise<ExtractResult> {
  if (!llmConfigured(ctx.user.id)) return { ok: false, error: "unavailable" };

  const { data: source } = await ctx.db.from("sources").select("id, ai_access").eq("id", sourceId).maybeSingle();
  if (!source) return { ok: false, error: "not_found" };
  if (source.ai_access !== "allowed") return { ok: false, error: "no_chunks" }; // a private source has nothing a model may read
  const { data: prior } = await ctx.db.from("review_batches").select("id").eq("source_id", sourceId).eq("origin", "inbox").limit(1);
  if (prior?.length) return { ok: false, batchId: prior[0].id, error: "already_extracted" };

  const { data: rows, count } = await ctx.db
    .from("source_chunks")
    .select("id, idx, content", { count: "exact" })
    .eq("source_id", sourceId)
    .order("idx")
    .limit(EXTRACT_CHUNK_CAP);
  // Excerpts cited as evidence by a private memory are never sent; the fence fails closed.
  let fence;
  try {
    fence = await loadFence(ctx.db);
  } catch {
    return { ok: false, error: "ai_failed" };
  }
  const chunks: ChunkRef[] = (rows ?? []).filter((c) => aiAllowed(fence, { chunkId: c.id })).map((c, i) => ({ ref: `c${i + 1}`, id: c.id, content: c.content }));
  if (!chunks.length) return { ok: false, error: "no_chunks" };
  const totalChunks = count ?? chunks.length;

  const existing = await existingTargets(ctx, chunks[0].content);
  const groups: ChunkRef[][] = [];
  for (let i = 0; i < chunks.length; i += INGEST_LIMITS.extractChunksPerCall) groups.push(chunks.slice(i, i + INGEST_LIMITS.extractChunksPerCall));
  const notes = [
    groups.length > 1 ? "These chunks are one part of a longer document; other parts are processed separately." : null,
    opts.focus === "self_intro" ? SELF_INTRO_NOTE : null,
  ].filter((n): n is string => n !== null);
  const note = notes.length ? notes.join("\n") : undefined;

  let outputs: ExtractionOutput[];
  try {
    outputs = await Promise.all(
      groups.map(async (g) =>
        (
          await structured({
            db: ctx.db,
            userId: ctx.user.id,
            kind: "extraction",
            model: MODELS.fast,
            system: EXTRACTION_SYSTEM,
            prompt: buildExtractionPrompt(g, existing, nonce(), note),
            schema: extractionSchema,
            maxTokens: 8000,
            timeoutMs: 90_000,
          })
        ).data,
      ),
    );
  } catch (e) {
    return { ok: false, error: e instanceof AiError && e.reason === "rate_limited" ? "rate_limited" : "ai_failed" };
  }

  const verified = verifyExtraction(outputs.map((output, i) => ({ output, chunks: groups[i] })), existing);
  const base = { analysedChunks: chunks.length, totalChunks, dropped: verified.dropped, droppedItems: verified.droppedItems };

  const { data: batch, error: batchError } = await ctx.db
    .from("review_batches")
    .insert({ user_id: ctx.user.id, origin: "inbox", source_id: sourceId })
    .select("id")
    .single();
  if (batchError || !batch) return { ok: false, error: "db" };

  const fail = async (): Promise<ExtractResult> => {
    // Proposals cannot be deleted by clients: reject what was inserted (a decision record, never
    // knowledge) and drop the batch so extraction can be retried. They keep source_id, so deleting
    // the source still redacts them.
    await ctx.db.rpc("reject_batch", { p_batch_id: batch.id });
    await ctx.db.from("review_batches").delete().eq("id", batch.id);
    return { ok: false, error: "db" };
  };

  const proposalIdByKey = new Map<string, string>();
  const evidence: { user_id: string; subject_proposal_id: string; cited_chunk_id: string; quote: string; stance: "supports" }[] = [];

  // Inserted one by one so each candidate's id is known for its evidence and for links (≤ 50 rows).
  for (const m of verified.memories) {
    const { data, error } = await ctx.db
      .from("proposals")
      .insert({
        user_id: ctx.user.id, batch_id: batch.id, type: "memory", origin: "inbox", source_id: sourceId,
        payload: memoryPayload(m, sourceId) as unknown as Json,
        rationale: "Extracted from the source; supported by the quoted passage.",
      })
      .select("id")
      .single();
    if (error || !data) return fail();
    proposalIdByKey.set(m.key, data.id);
    for (const q of m.quotes) evidence.push({ user_id: ctx.user.id, subject_proposal_id: data.id, cited_chunk_id: q.chunkId, quote: q.quote, stance: "supports" });
  }
  let links = 0;
  for (const l of verified.links) {
    const payload = linkPayload(l, proposalIdByKey);
    if (!payload) continue;
    const { data, error } = await ctx.db
      .from("proposals")
      .insert({
        user_id: ctx.user.id, batch_id: batch.id, type: "link", origin: "inbox", source_id: sourceId,
        payload: payload as unknown as Json,
        rationale: l.reason,
      })
      .select("id")
      .single();
    if (error || !data) return fail();
    links++;
    evidence.push({ user_id: ctx.user.id, subject_proposal_id: data.id, cited_chunk_id: l.quote.chunkId, quote: l.quote.quote, stance: "supports" });
  }
  if (evidence.length) {
    const { error } = await ctx.db.from("evidence").insert(evidence);
    if (error) return fail();
  }
  return { ok: true, batchId: batch.id, proposals: verified.memories.length + links, ...base };
}
