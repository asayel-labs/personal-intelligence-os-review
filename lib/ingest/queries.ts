import "server-only";
import { todaysVersions } from "@/lib/memory/current";
import type { Ctx } from "@/lib/memory/service";
import type { Json, KnowledgeOrigin, ProposalStatus } from "@/lib/supabase/types";
import { linkDependencies } from "./candidates";
import { INGEST_LIMITS } from "./limits";

/** Read models for the Inbox screens. Shaped for rendering: no raw rows reach the client. */

export type SourceSummary = {
  id: string;
  title: string;
  kind: "note" | "upload" | "chat";
  mime: string | null;
  byteSize: number | null;
  ingestedAt: string;
  hasOriginal: boolean;
  chunks: number;
  embedded: number;
  batchId: string | null;
  pending: number;
  approved: number;
  rejected: number;
};

export async function listSources(ctx: Ctx): Promise<SourceSummary[]> {
  const { data: sources, error } = await ctx.db
    .from("sources")
    .select("id, title, kind, mime, byte_size, ingested_at, storage_path")
    .in("kind", ["note", "upload", "chat"])
    .order("ingested_at", { ascending: false })
    .limit(INGEST_LIMITS.sourcesListed);
  if (error) throw new Error("sources could not be loaded");
  if (!sources?.length) return [];
  const ids = sources.map((s) => s.id);

  const [counts, batches] = await Promise.all([
    Promise.all(
      ids.map(async (id) => {
        const [all, done] = await Promise.all([
          ctx.db.from("source_chunks").select("id", { count: "exact", head: true }).eq("source_id", id),
          ctx.db.from("source_chunks").select("id", { count: "exact", head: true }).eq("source_id", id).not("embedding", "is", null),
        ]);
        return [id, { chunks: all.count ?? 0, embedded: done.count ?? 0 }] as const;
      }),
    ),
    ctx.db.from("review_batches").select("id, source_id, created_at").in("origin", ["inbox", "blind_spot"]).in("source_id", ids).order("created_at"),
  ]);
  const countBy = new Map(counts);
  const batchBySource = new Map<string, string>();
  for (const b of batches.data ?? []) if (b.source_id && !batchBySource.has(b.source_id)) batchBySource.set(b.source_id, b.id);

  const tally = new Map<string, Record<ProposalStatus, number>>();
  const batchIds = [...batchBySource.values()];
  if (batchIds.length) {
    const { data: props } = await ctx.db.from("proposals").select("batch_id, status, redacted_at").in("batch_id", batchIds).limit(2000);
    for (const p of props ?? []) {
      // A redacted proposal can no longer be decided: it does not count as waiting (matches the review screen).
      if (!p.batch_id || (p.redacted_at && p.status === "pending")) continue;
      const t = tally.get(p.batch_id) ?? { pending: 0, approved: 0, rejected: 0 };
      t[p.status]++;
      tally.set(p.batch_id, t);
    }
  }

  return sources.map((s) => {
    const batchId = batchBySource.get(s.id) ?? null;
    const t = (batchId && tally.get(batchId)) || { pending: 0, approved: 0, rejected: 0 };
    const c = countBy.get(s.id) ?? { chunks: 0, embedded: 0 };
    return {
      id: s.id,
      title: s.title,
      kind: s.kind as "note" | "upload" | "chat",
      mime: s.mime,
      byteSize: s.byte_size,
      ingestedAt: s.ingested_at,
      hasOriginal: Boolean(s.storage_path),
      chunks: c.chunks,
      embedded: c.embedded,
      batchId,
      ...t,
    };
  });
}

export type ReviewQuote = { chunkId: string; quote: string };
export type LinkEnd = { title: string | null; proposalId: string | null };
export type ReviewItem = {
  id: string;
  type: "memory" | "link" | "merge" | "version" | "retraction";
  status: ProposalStatus;
  /** Who proposed it (inbox extraction, dream, serendipity). */
  origin: KnowledgeOrigin;
  redacted: boolean;
  quotes: ReviewQuote[];
  /** Sent by an outside tool: whether these are the owner's words or the tool's conclusion. */
  relayed: { tool: string; basis: "said" | "inferred" } | null;
  /** The item's own source, when a batch covers several (connected accounts). */
  source: { id: string; title: string; url: string | null } | null;
  /** memory: the proposed fields (edited payload once approved with edits). */
  memory?: { kind: string; title: string; content: string; epistemic: string; validFrom: string | null; validTo: string | null; statedDates: { field: string; stated: string; why: string }[] };
  /** link: endpoints and relation; dependsOn lists memory proposals of this batch. */
  link?: { from: LinkEnd; to: LinkEnd; relation: string; reason: string; dependsOn: string[] };
  /** version / retraction (an answer to a question): the memory as it is and as it would become. */
  change?: { memoryId: string; changeType: "update" | "correct" | "retract"; before: { title: string; content: string } | null; title: string; content: string; validFrom: string | null; epistemic: string | null; /** Imported changes: may be read as either; `certain` false = the wording alone does not tell. */ either: boolean; certain: boolean };
  /** merge (Dream): the surviving memory, the one folded into it, and why — current titles. */
  merge?: { keep: LinkEnd; merge: LinkEnd; reason: string };
};

export type BatchView = {
  id: string;
  origin: KnowledgeOrigin;
  title: string | null;
  createdAt: string;
  source: { id: string; title: string; chunks: number } | null;
  items: ReviewItem[];
};

const obj = (v: Json | null | undefined): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const s = (v: unknown) => (typeof v === "string" ? v : null);

export async function getBatch(ctx: Ctx, batchId: string): Promise<BatchView | null> {
  const { data: batch } = await ctx.db.from("review_batches").select("id, source_id, created_at, origin, title").eq("id", batchId).maybeSingle();
  if (!batch) return null;
  const [{ data: rows }, source] = await Promise.all([
    ctx.db
      .from("proposals")
      .select("id, type, status, origin, payload, edited_payload, redacted_at, source_id")
      .eq("batch_id", batchId)
      .order("created_at")
      .order("id"),
    batch.source_id
      ? ctx.db.from("sources").select("id, title").eq("id", batch.source_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const proposals = (rows ?? []).filter((r) => r.type === "memory" || r.type === "link" || r.type === "merge" || r.type === "version" || r.type === "retraction");
  const ids = proposals.map((p) => p.id);
  const { data: ev } = ids.length
    ? await ctx.db.from("evidence").select("subject_proposal_id, cited_chunk_id, quote").in("subject_proposal_id", ids).is("sys_to", null)
    : { data: [] };
  const quotes = new Map<string, ReviewQuote[]>();
  for (const e of ev ?? []) {
    if (!e.subject_proposal_id || !e.cited_chunk_id || !e.quote) continue;
    quotes.set(e.subject_proposal_id, [...(quotes.get(e.subject_proposal_id) ?? []), { chunkId: e.cited_chunk_id, quote: e.quote }]);
  }

  // Titles for link endpoints: proposals of this batch, or current versions of existing memories.
  const proposalTitle = new Map<string, string | null>();
  for (const p of proposals) if (p.type === "memory") proposalTitle.set(p.id, s(obj(p.edited_payload ?? p.payload).title));
  const memoryIds = new Set<string>();
  for (const p of proposals) {
    if (p.type === "memory") continue;
    const pl = obj(p.payload);
    for (const k of ["memory_id", "from_memory_id", "to_memory_id", "keep_memory_id", "merge_memory_id"]) if (s(pl[k])) memoryIds.add(pl[k] as string);
  }
  const memoryTitle = new Map<string, string | null>();
  const memoryText = new Map<string, { title: string; content: string }>();
  if (memoryIds.size) {
    const { data: vers } = await ctx.db
      .from("memory_versions")
      .select("memory_id, title, content, sys_from, valid_from")
      .in("memory_id", [...memoryIds])
      .is("sys_to", null);
    for (const [id, v] of todaysVersions(vers ?? [])) {
      memoryTitle.set(id, v.title);
      if (v.title) memoryText.set(id, { title: v.title, content: v.content ?? "" });
    }
  }
  const end = (pl: Record<string, unknown>, side: "from" | "to"): LinkEnd => {
    const mem = s(pl[`${side}_memory_id`]);
    const prop = s(pl[`${side}_proposal_id`]);
    if (mem) return { title: memoryTitle.get(mem) ?? null, proposalId: null };
    return { title: prop ? proposalTitle.get(prop) ?? null : null, proposalId: prop };
  };

  let chunks = 0;
  if (source.data) {
    const { count } = await ctx.db.from("source_chunks").select("id", { count: "exact", head: true }).eq("source_id", source.data.id);
    chunks = count ?? 0;
  }

  const ownSources = batch.origin === "connector" ? [...new Set(proposals.map((p) => p.source_id).filter((x): x is string => x !== null))] : [];
  const { data: sourceRows } = ownSources.length ? await ctx.db.from("sources").select("id, title, external_url").in("id", ownSources) : { data: [] };
  const sourceOf = new Map((sourceRows ?? []).map((r) => [r.id, { id: r.id, title: r.title, url: r.external_url }]));

  const items: ReviewItem[] = proposals.map((p) => {
    const redacted = p.redacted_at !== null;
    const pl = obj(p.edited_payload ?? p.payload);
    const base = { id: p.id, type: p.type as ReviewItem["type"], status: p.status, origin: p.origin, redacted, quotes: redacted ? [] : quotes.get(p.id) ?? [], source: (!redacted && p.source_id && sourceOf.get(p.source_id)) || null,
      relayed: !redacted && s(pl.tool) && (pl.basis === "said" || pl.basis === "inferred") ? { tool: s(pl.tool)!, basis: pl.basis as "said" | "inferred" } : null };
    if (redacted) return base;
    if (p.type === "memory") {
      return {
        ...base,
        memory: {
          kind: s(pl.kind) ?? "memory",
          title: s(pl.title) ?? "",
          content: s(pl.content) ?? "",
          epistemic: s(pl.epistemic_status) ?? "fact",
          validFrom: s(pl.valid_from),
          validTo: s(pl.valid_to),
          statedDates: (Array.isArray(pl.stated_dates) ? pl.stated_dates : [])
            .filter((d): d is { field: string; stated: string; why: string } => !!d && typeof d === "object" && typeof (d as { stated?: unknown }).stated === "string")
            .slice(0, 4),
        },
      };
    }
    const raw = obj(p.payload);
    if (p.type === "version" || p.type === "retraction") {
      const memoryId = s(pl.memory_id) ?? "";
      const changeType = p.type === "retraction" ? "retract" : pl.change_type === "correct" ? "correct" : "update";
      return { ...base, change: { memoryId, changeType, before: memoryText.get(memoryId) ?? null, title: s(pl.title) ?? "", content: s(pl.content) ?? "", validFrom: s(pl.valid_from), epistemic: s(pl.epistemic_status), either: Boolean(pl.as_update && pl.as_correct), certain: pl.certain !== false } };
    }
    if (p.type === "merge") {
      const side = (k: string): LinkEnd => ({ title: s(raw[k]) ? memoryTitle.get(raw[k] as string) ?? null : null, proposalId: null });
      return { ...base, merge: { keep: side("keep_memory_id"), merge: side("merge_memory_id"), reason: s(raw.reason) ?? "" } };
    }
    return {
      ...base,
      link: { from: end(raw, "from"), to: end(raw, "to"), relation: s(raw.relation_type) ?? "relates_to", reason: s(raw.reason) ?? "", dependsOn: linkDependencies(raw) },
    };
  });

  return {
    id: batch.id,
    origin: batch.origin,
    title: batch.title,
    createdAt: batch.created_at,
    source: source.data ? { id: source.data.id, title: source.data.title, chunks } : null,
    items,
  };
}
