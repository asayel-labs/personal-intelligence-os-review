import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { embed, embeddingsConfigured, toVectorLiteral } from "@/lib/ai/embeddings";
import { AiError } from "@/lib/ai/errors";
import { loadFence, type Fence } from "@/lib/ai/privacy";

/** PostgREST "not in" list; private items are left out of indexing and of its counts. */
const notIn = (ids: Set<string>) => `(${[...ids].join(",")})`;
const skipVersions = <Q extends { not: (c: string, o: string, v: string) => Q }>(q: Q, f: Fence | null) => (f?.memoryIds.size ? q.not("memory_id", "in", notIn(f.memoryIds)) : q);
const skipChunks = <Q extends { not: (c: string, o: string, v: string) => Q }>(q: Q, f: Fence | null) => (f?.citedChunkIds.size ? q.not("id", "in", notIn(f.citedChunkIds)) : q);

const BATCH = 64;
const PER_CALL = 128; // items per action call (bounded; the client repeats while some remain)

export type IndexStatus = { versions: number; chunks: number };

/**
 * Readable knowledge with no embedding yet (e.g. seeded data). Includes superseded versions: time
 * travel searches what was believed at an earlier record time, so those versions need an embedding too.
 * Counts only.
 */
export async function unindexed(ctx: Ctx): Promise<IndexStatus> {
  const fence = await loadFence(ctx.db).catch(() => null); // counts only; indexing itself fails closed
  const [v, c] = await Promise.all([
    skipVersions(ctx.db.from("memory_versions").select("id", { count: "exact", head: true }).is("embedding", null).is("redacted_at", null).eq("retracted", false), fence),
    skipChunks(ctx.db.from("source_chunks").select("id, sources!inner(ai_access)", { count: "exact", head: true }).eq("sources.ai_access", "allowed").is("embedding", null), fence),
  ]);
  return { versions: v.count ?? 0, chunks: c.count ?? 0 };
}

export type BackfillResult = { ok: true; indexed: number; remaining: IndexStatus } | { ok: false; error: "unavailable" | "rate_limited" | "failed" };

/**
 * Embeds up to PER_CALL unindexed items (versions first, then chunks) and stores each embedding once
 * (the guard triggers allow setting an embedding exactly once). Bounded per call; usage is logged and
 * counted against the user's limits like any embedding call.
 */
export async function backfillEmbeddings(ctx: Ctx): Promise<BackfillResult> {
  if (!embeddingsConfigured(ctx.user.id)) return { ok: false, error: "unavailable" };
  let indexed = 0;
  try {
    const fence = await loadFence(ctx.db);
    const { data: versions } = await skipVersions(
      ctx.db.from("memory_versions").select("id, title, content").is("embedding", null).is("redacted_at", null).eq("retracted", false),
      fence,
    ).limit(PER_CALL);
    const vrows = (versions ?? []).filter((v) => v.content);
    for (let i = 0; i < vrows.length; i += BATCH) {
      const part = vrows.slice(i, i + BATCH);
      const vectors = await embed(ctx.db, ctx.user.id, part.map((v) => `${v.title ?? ""}\n${v.content}`));
      for (let k = 0; k < part.length; k++) {
        const { error } = await ctx.db.from("memory_versions").update({ embedding: toVectorLiteral(vectors[k]) }).eq("id", part[k].id).is("embedding", null);
        if (!error) indexed++;
      }
    }
    const room = PER_CALL - vrows.length;
    if (room > 0) {
      const { data: chunks } = await skipChunks(ctx.db.from("source_chunks").select("id, content, sources!inner(ai_access)").eq("sources.ai_access", "allowed").is("embedding", null), fence).limit(room);
      const crows = chunks ?? [];
      for (let i = 0; i < crows.length; i += BATCH) {
        const part = crows.slice(i, i + BATCH);
        const vectors = await embed(ctx.db, ctx.user.id, part.map((c) => c.content));
        for (let k = 0; k < part.length; k++) {
          const { error } = await ctx.db.from("source_chunks").update({ embedding: toVectorLiteral(vectors[k]) }).eq("id", part[k].id).is("embedding", null);
          if (!error) indexed++;
        }
      }
    }
  } catch (e) {
    if (e instanceof AiError) return { ok: false, error: e.reason === "rate_limited" ? "rate_limited" : e.reason === "unavailable" ? "unavailable" : "failed" };
    return { ok: false, error: "failed" };
  }
  return { ok: true, indexed, remaining: await unindexed(ctx) };
}

export type ResetResult = { ok: true; memories: number; storageRemoved: boolean } | { ok: false; error: "not_demo" | "too_soon" | "failed" };

/** Demo account only (the database refuses everyone else): restore the synthetic seed. */
export async function resetDemo(ctx: Ctx): Promise<ResetResult> {
  const { data, error } = await ctx.db.rpc("reset_demo");
  if (error) return { ok: false, error: error.code === "42501" ? "not_demo" : error.code === "55P03" ? "too_soon" : "failed" };
  const result = data as { seeded?: { memories?: number }; storage_paths_to_remove?: string[] } | null;
  const paths = result?.storage_paths_to_remove ?? [];
  let storageRemoved = true;
  if (paths.length) {
    const { error: rmErr } = await ctx.db.storage.from("sources").remove(paths);
    storageRemoved = !rmErr;
  }
  return { ok: true, memories: result?.seeded?.memories ?? 0, storageRemoved };
}
