import "server-only";
import { createClient, type ServerClient } from "@/lib/supabase/server";
import { requireUser, type CurrentUser } from "@/lib/auth/user";
import { embed, embeddingsConfigured, toVectorLiteral } from "@/lib/ai/embeddings";
import { aiAllowed, loadFence } from "@/lib/ai/privacy";
import type {
  AiAccess, ChangeType, ConflictRow, EvidenceForRow, ExternalAccess, HistoryRow, KnowledgeAtRow, KnowledgeOrigin, LinkAtRow, MemoryKind,
} from "@/lib/supabase/types";
import { toMemoryError } from "./errors";
import type { AsOf, CreateMemoryInput, FlagConflictInput, LinkInput, RecordChangeInput, ResolveConflictInput } from "./schemas";
import { conflictGroup, type ConflictGroup } from "./conflict-judge";

/**
 * lib/memory — the single path for reading and writing knowledge.
 * Every function verifies the session (requireUser) and runs as that user, so RLS and the
 * database guard triggers apply. Versions are append-only; all changes go through RPCs.
 */
export type Ctx = { db: ServerClient; user: CurrentUser };

export async function context(): Promise<Ctx> {
  const user = await requireUser();
  return { db: await createClient(), user };
}

/**
 * Best-effort embedding: search falls back to lexical ranking when unavailable. A memory marked
 * private is never embedded; it stays searchable by keywords.
 */
export async function tryEmbed(ctx: Ctx, text: string, memoryId?: string): Promise<string | undefined> {
  if (!embeddingsConfigured(ctx.user.id)) return undefined;
  try {
    if (memoryId && !aiAllowed(await loadFence(ctx.db), { memoryId })) return undefined;
    const [v] = await embed(ctx.db, ctx.user.id, [text]);
    return toVectorLiteral(v);
  } catch {
    return undefined;
  }
}

/**
 * `skipEmbedding`: the caller writes without any model call (approved knowledge import);
 * the version stays unindexed until the owner runs indexing, which embeds only what has no vector.
 */
type WriteOpts = { sourceId?: string; skipEmbedding?: boolean };

export async function createMemory(ctx: Ctx, input: CreateMemoryInput & WriteOpts) {
  const embedding = input.skipEmbedding ? undefined : await tryEmbed(ctx, `${input.title}\n${input.content}`);
  const { data, error } = await ctx.db.rpc("create_memory", {
    p_kind: input.kind,
    p_title: input.title,
    p_content: input.content,
    p_valid_from: input.validFrom,
    p_valid_to: input.validTo,
    p_epistemic: input.epistemic,
    p_reason: input.reason,
    p_source_id: input.sourceId,
    p_embedding: embedding,
  });
  if (error || !data?.[0]) throw toMemoryError(error);
  return data[0];
}

/** The current version's vector when its title and content equal the new ones: reused, not re-embedded. */
async function unchangedEmbedding(ctx: Ctx, memoryId: string, title: string | undefined, content: string | undefined): Promise<string | undefined> {
  if (title === undefined || content === undefined) return undefined;
  const { data } = await ctx.db
    .from("memory_versions")
    .select("title, content, embedding")
    .eq("memory_id", memoryId)
    .is("sys_to", null)
    .not("embedding", "is", null)
    .limit(1)
    .maybeSingle();
  return data && data.title === title && data.content === content && typeof data.embedding === "string" ? data.embedding : undefined;
}

export async function recordChange(ctx: Ctx, input: RecordChangeInput & WriteOpts) {
  const embedding =
    input.changeType === "retract" || input.skipEmbedding
      ? undefined
      : ((await unchangedEmbedding(ctx, input.memoryId, input.title, input.content)) ?? (await tryEmbed(ctx, `${input.title}\n${input.content}`, input.memoryId)));
  const { data, error } = await ctx.db.rpc("record_change", {
    p_memory_id: input.memoryId,
    p_change_type: input.changeType,
    p_title: input.title,
    p_content: input.content,
    p_valid_from: input.validFrom,
    p_valid_to: input.validTo,
    p_reason: input.reason,
    p_epistemic: input.epistemic,
    p_expected_version: input.expectedVersion,
    p_source_id: input.sourceId,
    p_embedding: embedding,
  });
  if (error || !data) throw toMemoryError(error);
  return data;
}

export async function redactVersion(ctx: Ctx, versionId: string) {
  const { error } = await ctx.db.rpc("redact_version", { p_version_id: versionId });
  if (error) throw toMemoryError(error);
}

export async function deleteMemory(ctx: Ctx, memoryId: string) {
  const { data, error } = await ctx.db.rpc("delete_memory", { p_memory_id: memoryId });
  if (error) throw toMemoryError(error);
  return data === true;
}

export async function createLink(ctx: Ctx, input: LinkInput, classification: "user" | "inferred" = "user") {
  const { data, error } = await ctx.db.rpc("create_link", {
    p_from: input.from,
    p_to: input.to,
    p_relation: input.relation,
    p_reason: input.reason,
    p_classification: classification,
    p_valid_from: input.validFrom,
    p_valid_to: input.validTo,
  });
  if (error || !data) throw toMemoryError(error);
  return data;
}

export async function retractLink(ctx: Ctx, linkId: string) {
  const { error } = await ctx.db.rpc("retract_link", { p_link_id: linkId });
  if (error) throw toMemoryError(error);
}

// ── Reads (temporal) ─────────────────────────────────────────────────────────

/** What the brain believed at system time `sys` about valid time `valid` (both default to now). */
export async function knowledgeAt(ctx: Ctx, asOf: AsOf = {}): Promise<KnowledgeAtRow[]> {
  const { data, error } = await ctx.db.rpc("knowledge_at", { p_sys: asOf.sys, p_valid: asOf.valid });
  if (error) throw toMemoryError(error);
  return data ?? [];
}

export async function linksAt(ctx: Ctx, asOf: AsOf = {}): Promise<LinkAtRow[]> {
  const { data, error } = await ctx.db.rpc("links_at", { p_sys: asOf.sys, p_valid: asOf.valid });
  if (error) throw toMemoryError(error);
  return data ?? [];
}

export async function history(ctx: Ctx, memoryId: string): Promise<HistoryRow[]> {
  const { data, error } = await ctx.db.rpc("memory_history", { p_memory_id: memoryId });
  if (error) throw toMemoryError(error);
  return data ?? [];
}

export async function getMemory(ctx: Ctx, memoryId: string) {
  const { data, error } = await ctx.db.from("memories").select("id, kind, status, merged_into_id, ai_access, external_access, created_at").eq("id", memoryId).maybeSingle();
  if (error) throw toMemoryError(error);
  return data as { id: string; kind: MemoryKind; status: "active" | "merged"; merged_into_id: string | null; ai_access: AiAccess; external_access: ExternalAccess; created_at: string } | null;
}

/**
 * The owner's per-item AI setting. A setting, not content: no version is written and history
 * is unchanged. RLS limits it to the caller's own memory; only this column is writable.
 */
export async function setAiAccess(ctx: Ctx, memoryId: string, access: AiAccess): Promise<boolean> {
  const { data, error } = await ctx.db.from("memories").update({ ai_access: access }).eq("id", memoryId).select("id");
  if (error) throw toMemoryError(error);
  return (data ?? []).length === 1;
}

/** Ids of the caller's memories kept away from AI, for display only (RLS: own rows). */
export async function privateMemoryIds(ctx: Ctx): Promise<Set<string>> {
  const { data, error } = await ctx.db.from("memories").select("id").eq("ai_access", "private");
  if (error) throw toMemoryError(error);
  return new Set((data ?? []).map((r: { id: string }) => r.id));
}

export type FeedItem = {
  version_id: string; memory_id: string; version_no: number; title: string | null; change_type: ChangeType; change_reason: string | null;
  sys_from: string; valid_from: string; valid_to: string | null; origin: KnowledgeOrigin; proposal_id: string | null; retracted: boolean;
  redacted_at: string | null; kind: MemoryKind | null;
};

/** Global change feed: every recorded change (system "carry" re-assertions excluded), newest first. */
export async function changeFeed(
  ctx: Ctx,
  opts: { limit?: number; before?: string; sys?: string; type?: Exclude<ChangeType, "carry"> } = {},
): Promise<FeedItem[]> {
  let q = ctx.db
    .from("memory_versions")
    .select("id, memory_id, version_no, title, change_type, change_reason, sys_from, valid_from, valid_to, origin, proposal_id, retracted, redacted_at")
    .neq("change_type", "carry")
    .order("sys_from", { ascending: false })
    .order("version_no", { ascending: false })
    .limit(Math.min(opts.limit ?? 50, 200));
  if (opts.before) q = q.lt("sys_from", opts.before);
  if (opts.sys) q = q.lte("sys_from", opts.sys);
  if (opts.type) q = q.eq("change_type", opts.type);
  const { data, error } = await q;
  if (error) throw toMemoryError(error);
  const rows = data ?? [];
  const ids = [...new Set(rows.map((r) => r.memory_id))];
  const kinds = new Map<string, MemoryKind>();
  if (ids.length) {
    const { data: mems } = await ctx.db.from("memories").select("id, kind").in("id", ids);
    for (const m of mems ?? []) kinds.set(m.id, m.kind);
  }
  return rows.map((r) => ({ ...r, version_id: r.id, kind: kinds.get(r.memory_id) ?? null }));
}

/**
 * Bounds of the user's history for the time-travel slider: the earliest instant on either axis
 * (first recorded change, earliest valid_from), plus the UTC days on which changes were recorded.
 */
export async function historySpan(ctx: Ctx): Promise<{ first: string | null; changeDays: string[] }> {
  const [bySys, byValid, days] = await Promise.all([
    ctx.db.from("memory_versions").select("sys_from").order("sys_from", { ascending: true }).limit(1),
    ctx.db.from("memory_versions").select("valid_from").order("valid_from", { ascending: true }).limit(1),
    ctx.db.from("memory_versions").select("sys_from").neq("change_type", "carry").order("sys_from", { ascending: false }).limit(500),
  ]);
  if (bySys.error || byValid.error || days.error) throw toMemoryError(bySys.error ?? byValid.error ?? days.error);
  const ends = [bySys.data?.[0]?.sys_from, byValid.data?.[0]?.valid_from].filter((v): v is string => Boolean(v));
  const first = ends.length ? ends.reduce((x, y) => (Date.parse(x) <= Date.parse(y) ? x : y)) : null;
  const changeDays = [...new Set((days.data ?? []).map((d) => new Date(d.sys_from).toISOString().slice(0, 10)))];
  return { first, changeDays };
}

/** One memory with its complete history (null when it does not exist or is not the user's). */
export async function memoryDetail(ctx: Ctx, memoryId: string) {
  const memory = await getMemory(ctx, memoryId);
  if (!memory) return null;
  return { memory, history: await history(ctx, memoryId) };
}

/** Titles of the owner's sources (RLS-scoped), to name a version's source instead of showing its id. */
export async function sourceTitles(ctx: Ctx, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].slice(0, 200);
  if (!unique.length) return new Map();
  const { data, error } = await ctx.db.from("sources").select("id, title").in("id", unique);
  if (error) throw toMemoryError(error);
  return new Map((data ?? []).map((r) => [r.id, r.title]));
}

export type VersionLite = {
  id: string; memory_id: string; version_no: number; title: string | null; content: string | null; change_type: ChangeType;
  valid_from: string; valid_to: string | null; sys_from: string; sys_to: string | null; retracted: boolean; redacted_at: string | null;
};

export async function versionsByIds(ctx: Ctx, ids: string[]): Promise<VersionLite[]> {
  const unique = [...new Set(ids)].slice(0, 200);
  if (!unique.length) return [];
  const { data, error } = await ctx.db
    .from("memory_versions")
    .select("id, memory_id, version_no, title, content, change_type, valid_from, valid_to, sys_from, sys_to, retracted, redacted_at")
    .in("id", unique);
  if (error) throw toMemoryError(error);
  return data ?? [];
}

/** Knowledge and links at two bitemporal points (input of the snapshot diff). */
export async function snapshotPair(ctx: Ctx, a: AsOf, b: AsOf) {
  const [ka, kb, la, lb] = await Promise.all([knowledgeAt(ctx, a), knowledgeAt(ctx, b), linksAt(ctx, a), linksAt(ctx, b)]);
  return { a: { knowledge: ka, links: la }, b: { knowledge: kb, links: lb } };
}

// ── Conflicts (detections; only a user action resolves them) ───────

export type ConflictView = ConflictRow & { a: VersionLite | null; b: VersionLite | null };

/** Conflicts newest first with both versions; optionally only those touching one memory. */
export async function listConflicts(ctx: Ctx, opts: { memoryId?: string; limit?: number } = {}): Promise<ConflictView[]> {
  let q = ctx.db
    .from("conflicts")
    .select("id, user_id, version_a, version_b, relation, kind, explanation, detected_by, status, resolution, created_at, resolved_at")
    .order("created_at", { ascending: false })
    .limit(Math.min(opts.limit ?? 100, 200));
  if (opts.memoryId) {
    const { data: own, error } = await ctx.db.from("memory_versions").select("id").eq("memory_id", opts.memoryId).limit(300);
    if (error) throw toMemoryError(error);
    const ids = (own ?? []).map((v) => v.id);
    if (!ids.length) return [];
    const list = ids.join(",");
    q = q.or(`version_a.in.(${list}),version_b.in.(${list})`);
  }
  const { data, error } = await q;
  if (error) throw toMemoryError(error);
  const rows = data ?? [];
  const versions = new Map((await versionsByIds(ctx, rows.flatMap((c) => [c.version_a, c.version_b]))).map((v) => [v.id, v]));
  return rows.map((c) => ({ ...c, a: versions.get(c.version_a) ?? null, b: versions.get(c.version_b) ?? null }));
}

/** Open conflicts by presentation group (conflictGroup): one count per kind of attention needed. */
export async function openConflictCounts(ctx: Ctx): Promise<Record<ConflictGroup, number> & { total: number }> {
  const { data, error } = await ctx.db.from("conflicts").select("relation, kind").eq("status", "open").limit(5000);
  if (error) throw toMemoryError(error);
  const out = { contradiction: 0, tension: 0, overlap: 0, total: 0 };
  for (const c of data ?? []) {
    out[conflictGroup(c.relation, c.kind)] += 1;
    out.total += 1;
  }
  return out;
}

export async function flagConflict(ctx: Ctx, input: FlagConflictInput, detectedBy: "user" | "on_write" | "dream" = "user") {
  const { data, error } = await ctx.db.rpc("flag_conflict", {
    p_version_a: input.versionA,
    p_version_b: input.versionB,
    p_relation: input.relation,
    p_explanation: input.explanation,
    p_detected_by: detectedBy,
    ...(input.kind ? { p_kind: input.kind } : {}),
  });
  if (error || !data) throw toMemoryError(error);
  return data;
}

export async function resolveConflict(ctx: Ctx, input: ResolveConflictInput) {
  const { error } = await ctx.db.rpc("resolve_conflict", { p_conflict_id: input.id, p_status: input.status, p_resolution: input.resolution });
  if (error) throw toMemoryError(error);
}

export type EvidenceView = {
  id: string;
  /** Verbatim text of the cited source chunk or memory version (null when redacted). Untrusted: render as text only. */
  quote: string | null;
  stance: string;
  supportCheck: EvidenceForRow["support_check"];
  cited:
    | { type: "source"; id: string; title: string | null }
    | { type: "version"; id: string; memoryId: string | null; title: string | null }
    | null;
};

/**
 * Evidence attached to one memory version (or link), visible at system time `sys` (default: now).
 * Temporal visibility is decided in SQL by evidence_for (no leakage from the future);
 * this only adds the titles of what is cited, read under the same RLS session.
 */
export async function evidenceFor(ctx: Ctx, subject: { versionId?: string; linkId?: string }, sys?: string): Promise<EvidenceView[]> {
  const { data, error } = await ctx.db.rpc("evidence_for", { p_version_id: subject.versionId, p_link_id: subject.linkId, p_sys: sys });
  if (error) throw toMemoryError(error);
  const rows = (data ?? []).slice(0, 50);
  const sourceIds = [...new Set(rows.map((r) => r.source_id).filter((v): v is string => !!v))];
  const versionIds = [...new Set(rows.map((r) => r.cited_version_id).filter((v): v is string => !!v))];
  const sourceTitle = new Map<string, string>();
  const versionInfo = new Map<string, { memory_id: string; title: string | null }>();
  if (sourceIds.length) {
    const { data: s, error: e } = await ctx.db.from("sources").select("id, title").in("id", sourceIds);
    if (e) throw toMemoryError(e);
    for (const r of s ?? []) sourceTitle.set(r.id, r.title);
  }
  if (versionIds.length) {
    const { data: v, error: e } = await ctx.db.from("memory_versions").select("id, memory_id, title").in("id", versionIds);
    if (e) throw toMemoryError(e);
    for (const r of v ?? []) versionInfo.set(r.id, { memory_id: r.memory_id, title: r.title });
  }
  return rows.map((r) => ({
    id: r.evidence_id,
    quote: r.quote,
    stance: r.stance,
    supportCheck: r.support_check,
    cited: r.source_id
      ? { type: "source" as const, id: r.source_id, title: sourceTitle.get(r.source_id) ?? null }
      : r.cited_version_id
        ? {
            type: "version" as const,
            id: r.cited_version_id,
            memoryId: versionInfo.get(r.cited_version_id)?.memory_id ?? null,
            title: versionInfo.get(r.cited_version_id)?.title ?? null,
          }
        : null,
  }));
}
