import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { embed, embeddingsConfigured, toVectorLiteral } from "@/lib/ai/embeddings";
import type { AsOf } from "@/lib/memory/schemas";
import type { KnowledgeAtRow, RelationType } from "@/lib/supabase/types";
import { lexicalQuery } from "./query";
import { rankForIntent, selfIntent } from "./intent";
import { aiAllowed, loadFence, type Fence } from "@/lib/ai/privacy";
import { unindexed } from "@/lib/maintenance/service";

export type EvidenceItem = {
  ref: { type: "version" | "chunk"; id: string };
  memoryId: string | null;
  sourceId: string | null;
  title: string;
  text: string;
  score: number;
  /**
   * Present when the item entered through graph expansion: why it is relevant. `link` = a memory
   * link (relation + reason); `evidence` = provenance (a source excerpt cited as evidence by a
   * retrieved memory, or a memory whose evidence cites a retrieved excerpt; reason = the quote).
   */
  via?: { kind: "link" | "evidence"; fromMemoryId: string; relation: RelationType; reason: string; depth: number };
};

export type SearchResult = {
  items: EvidenceItem[];
  /** The question was embedded and compared with stored vectors. */
  semantic: boolean;
  /**
   * Readable items that have no vector yet (counted only when embeddings are on). Above 0, meaning-based
   * ranking cannot see them: the caller says so instead of reading an empty result as "nothing known".
   */
  indexGap: number;
};

/**
 * Hybrid retrieval (ARCHITECTURE §5): lexical + (optional) vector + RRF inside Postgres, with
 * as-of filters applied in SQL; then bounded graph expansion (≤ 2 hops) from the top memories.
 * Expanded items carry their path so answers can say why they were included.
 */
export async function search(
  ctx: Ctx,
  query: string,
  asOf: AsOf = {},
  /** `forAi`: the items will be sent to a model, so private items are dropped at every stage. */
  opts: { limit?: number; expand?: boolean; forAi?: boolean; /** A reasoning question about the asker reads the profile kinds (./intent). */ selfFallback?: boolean } = {},
): Promise<SearchResult> {
  const q = query.trim().slice(0, 1000);
  if (!q) return { items: [], semantic: false, indexGap: 0 };
  const fence: Fence | null = opts.forAi ? await loadFence(ctx.db) : null; // throws → no AI call (fail closed)
  const ok = (i: { memoryId?: string | null; ref?: EvidenceItem["ref"] }) => !fence || aiAllowed(fence, i);
  let embedding: string | undefined;
  if (embeddingsConfigured(ctx.user.id)) {
    try {
      embedding = toVectorLiteral((await embed(ctx.db, ctx.user.id, [q]))[0]);
    } catch {
      embedding = undefined; // lexical-only; reported via `semantic: false`
    }
  }
  const limit = Math.min(opts.limit ?? 10, 30);
  // knowledge_at (as-of applied in SQL) is read at most once, shared by the intent and both expansions.
  let visibleCache: Map<string, KnowledgeAtRow> | null = null;
  const visible = async () => {
    if (!visibleCache) {
      const { data } = await ctx.db.rpc("knowledge_at", { p_sys: asOf.sys, p_valid: asOf.valid });
      visibleCache = new Map((data ?? []).map((k) => [k.memory_id, k]));
    }
    return visibleCache;
  };
  const gap = embedding ? unindexed(ctx).then((u) => u.versions + u.chunks).catch(() => 0) : Promise.resolve(0);
  const { data, error } = await ctx.db.rpc("search_knowledge", {
    p_query: lexicalQuery(q), p_embedding: embedding, p_sys: asOf.sys, p_valid: asOf.valid, p_limit: limit,
  });
  if (error) throw new Error("search failed");
  const items: EvidenceItem[] = (data ?? []).map((r) => ({
    ref: { type: r.item_type, id: r.item_id } as EvidenceItem["ref"],
    memoryId: r.memory_id,
    sourceId: r.source_id,
    title: r.title ?? "",
    text: r.snippet ?? "",
    score: r.score,
  })).filter(ok);

  // Full text for the cited items (snippets are truncated; quotes must match the full text).
  const versionIds = items.filter((i) => i.ref.type === "version").map((i) => i.ref.id);
  const chunkIds = items.filter((i) => i.ref.type === "chunk").map((i) => i.ref.id);
  const [{ data: vers }, { data: chunks }] = await Promise.all([
    versionIds.length ? ctx.db.from("memory_versions").select("id, content").in("id", versionIds) : Promise.resolve({ data: [] as { id: string; content: string | null }[] }),
    chunkIds.length ? ctx.db.from("source_chunks").select("id, content").in("id", chunkIds) : Promise.resolve({ data: [] as { id: string; content: string }[] }),
  ]);
  const full = new Map<string, string>();
  for (const v of vers ?? []) if (v.content) full.set(v.id, v.content);
  for (const c of chunks ?? []) full.set(c.id, c.content);
  for (const i of items) i.text = full.get(i.ref.id) ?? i.text;

  // A question about the owner as a whole ("نبذة عني", "ما مهاراتي؟") is answered by kinds of
  // knowledge, not by its words (./intent). Those items lead when ranking had only words to go on,
  // and alternate with the meaning-based ranking otherwise; the result keeps the same limit.
  const plan = selfIntent(q, { selfFallback: opts.selfFallback });
  if (plan) {
    const rows = [...(await visible()).values()]
      .filter((k) => k.content && ok({ memoryId: k.memory_id, ref: { type: "version", id: k.version_id } }))
      .map((k) => ({ memoryId: k.memory_id, kind: k.kind, title: k.title, content: k.content, validFrom: k.valid_from, k }));
    const own: EvidenceItem[] = rankForIntent(plan, rows, limit).map(({ k }) => ({
      ref: { type: "version", id: k.version_id }, memoryId: k.memory_id, sourceId: k.source_id, title: k.title, text: k.content, score: 0,
    }));
    const order = embedding ? interleave(items, own) : [...own, ...items];
    const seen = new Set<string>();
    const merged = order.filter((i) => {
      const key = i.memoryId ?? `${i.ref.type}:${i.ref.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    items.splice(0, items.length, ...merged.slice(0, limit));
  }

  if (opts.expand !== false) {
    items.push(...(await provenance(ctx, items, asOf, visible)).filter(ok));

    const seeds = [...new Set(items.filter((i) => !i.via).map((i) => i.memoryId).filter((m): m is string => Boolean(m)))].slice(0, 10);
    if (seeds.length) {
      const { data: hops } = await ctx.db.rpc("graph_neighbors", { p_seeds: seeds, p_depth: 1, p_sys: asOf.sys, p_valid: asOf.valid, p_limit: 12 });
      const known = new Set(items.map((i) => i.memoryId));
      const newIds = (hops ?? []).filter((h) => !known.has(h.memory_id));
      if (newIds.length) {
        const byMemory = await visible();
        for (const h of newIds) {
          const k = byMemory.get(h.memory_id);
          if (!k || known.has(k.memory_id) || !ok({ memoryId: k.memory_id, ref: { type: "version", id: k.version_id } })) continue;
          known.add(k.memory_id);
          items.push({
            ref: { type: "version", id: k.version_id }, memoryId: k.memory_id, sourceId: k.source_id, title: k.title, text: k.content, score: 0,
            via: { kind: "link", fromMemoryId: h.from_memory_id, relation: h.relation_type, reason: h.reason, depth: h.depth },
          });
        }
      }
    }
  }
  return { items, semantic: Boolean(embedding), indexGap: await gap };
}

function interleave<T>(a: T[], b: T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
}

type KnowledgeRow = Pick<KnowledgeAtRow, "memory_id" | "version_id" | "source_id" | "title" | "content">;

const PROVENANCE_MAX = 6;

/**
 * Provenance expansion (one hop over `evidence`, both directions), bounded to PROVENANCE_MAX items:
 *   retrieved memory version → the source excerpts it cites as evidence;
 *   retrieved source excerpt → the memories whose evidence cites it (their version visible at as-of).
 * Every filter is applied in the query (SQL level): evidence by its own record time, excerpts by
 * their source's ingestion time and their own creation time, memories through knowledge_at.
 */
async function provenance(ctx: Ctx, seeds: EvidenceItem[], asOf: AsOf, visible: () => Promise<Map<string, KnowledgeRow>>): Promise<EvidenceItem[]> {
  const versionIds = seeds.filter((i) => i.ref.type === "version").map((i) => i.ref.id);
  const chunkIds = seeds.filter((i) => i.ref.type === "chunk").map((i) => i.ref.id);
  const memoryOfVersion = new Map(seeds.filter((i) => i.ref.type === "version" && i.memoryId).map((i) => [i.ref.id, i.memoryId as string]));
  const knownChunks = new Set(chunkIds);
  const knownMemories = new Set(seeds.map((i) => i.memoryId).filter(Boolean));
  const evidenceAt = <Q extends { lte: (c: string, v: string) => Q; or: (f: string) => Q; is: (c: string, v: null) => Q }>(q: Q): Q =>
    asOf.sys ? q.lte("sys_from", asOf.sys).or(`sys_to.is.null,sys_to.gt."${asOf.sys}"`) : q.is("sys_to", null);

  // A version written again with an end date ('carry') is supported by the evidence of the one it repeats.
  const seedOf = new Map(versionIds.map((id) => [id, id]));
  for (let ids = versionIds, n = 0; ids.length && n < 50; n++) {
    const { data } = await ctx.db.from("memory_versions").select("id, supersedes_version_id").in("id", ids).eq("change_type", "carry");
    ids = [];
    for (const v of data ?? []) if (v.supersedes_version_id && !seedOf.has(v.supersedes_version_id)) {
      seedOf.set(v.supersedes_version_id, seedOf.get(v.id)!);
      ids.push(v.supersedes_version_id);
    }
  }

  const [cites, citedBy] = await Promise.all([
    versionIds.length
      ? evidenceAt(ctx.db.from("evidence").select("subject_version_id, cited_chunk_id, quote").in("subject_version_id", [...seedOf.keys()]).not("cited_chunk_id", "is", null)).limit(40)
      : Promise.resolve({ data: [] as { subject_version_id: string | null; cited_chunk_id: string | null; quote: string | null }[] }),
    chunkIds.length
      ? evidenceAt(ctx.db.from("evidence").select("subject_version_id, cited_chunk_id, quote").in("cited_chunk_id", chunkIds).not("subject_version_id", "is", null)).limit(40)
      : Promise.resolve({ data: [] as { subject_version_id: string | null; cited_chunk_id: string | null; quote: string | null }[] }),
  ]);

  const out: EvidenceItem[] = [];

  // memory → cited excerpts (in seed order)
  const wanted = new Map<string, { from: string; quote: string }>();
  for (const v of versionIds) {
    for (const e of cites.data ?? []) {
      if (seedOf.get(e.subject_version_id ?? "") !== v || !e.cited_chunk_id || knownChunks.has(e.cited_chunk_id) || wanted.has(e.cited_chunk_id)) continue;
      wanted.set(e.cited_chunk_id, { from: memoryOfVersion.get(v) ?? "", quote: e.quote ?? "" });
    }
  }
  if (wanted.size) {
    let q = ctx.db.from("source_chunks").select("id, content, source_id, sources!inner(title, ingested_at)").in("id", [...wanted.keys()]);
    if (asOf.sys) q = q.lte("created_at", asOf.sys).lte("sources.ingested_at", asOf.sys);
    const { data: chunks } = await q;
    const byId = new Map((chunks ?? []).map((c) => [c.id, c]));
    for (const [id, w] of wanted) {
      const c = byId.get(id);
      if (!c || out.length >= PROVENANCE_MAX) continue;
      const src = (Array.isArray(c.sources) ? c.sources[0] : c.sources) as { title: string } | null;
      out.push({ ref: { type: "chunk", id: c.id }, memoryId: null, sourceId: c.source_id, title: src?.title ?? "", text: c.content, score: 0,
        via: { kind: "evidence", fromMemoryId: w.from, relation: "derived_from", reason: w.quote, depth: 1 } });
      knownChunks.add(c.id);
    }
  }

  // excerpt → memories citing it
  const citing = (citedBy.data ?? []).filter((e) => e.subject_version_id);
  if (citing.length && out.length < PROVENANCE_MAX) {
    const { data: vers } = await ctx.db.from("memory_versions").select("id, memory_id").in("id", citing.map((e) => e.subject_version_id as string));
    const memOf = new Map((vers ?? []).map((v) => [v.id, v.memory_id]));
    const byMemory = await visible();
    for (const e of citing) {
      const m = memOf.get(e.subject_version_id as string);
      const k = m ? byMemory.get(m) : undefined;
      if (!k || knownMemories.has(k.memory_id) || out.length >= PROVENANCE_MAX) continue;
      knownMemories.add(k.memory_id);
      out.push({ ref: { type: "version", id: k.version_id }, memoryId: k.memory_id, sourceId: k.source_id, title: k.title, text: k.content, score: 0,
        via: { kind: "evidence", fromMemoryId: k.memory_id, relation: "derived_from", reason: e.quote ?? "", depth: 1 } });
    }
  }
  return out;
}
