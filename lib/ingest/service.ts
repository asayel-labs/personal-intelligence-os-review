import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { AiError } from "@/lib/ai/errors";
import { embed, embeddingsConfigured, toVectorLiteral } from "@/lib/ai/embeddings";
import { aiAllowed, loadFence } from "@/lib/ai/privacy";
import type { AiAccess, Json } from "@/lib/supabase/types";
import { chunkText } from "./chunk";
import { canonicalChatText } from "./chat-batch";
import { checkFile, decodeUtf8, normalizeText, safeStorageName, titleFromFileName, titleFromText, cleanTitle, type SourceMime } from "./file";
import { INGEST_LIMITS } from "./limits";
import { extractPdfText } from "./pdf";
import { planApproval, planRejection, resolveLinkPayload, type ProposalLite } from "./candidates";

/**
 * lib/ingest — the Knowledge Inbox pipeline (ARCHITECTURE §9). Every read and write runs as the
 * signed-in user (RLS + guard triggers); nothing here uses a privileged key.
 *
 *   intake  → source row (stored without approval) + original in Storage + chunks
 *   embed   → chunk embeddings, set once; failure keeps the source (lexical search still works)
 *   extract → see ./extract.ts (AI) — one review batch of proposals with verified quotes
 *   review  → approveSelected / rejectProposals (one action per batch)
 *   delete  → deleteSource (dependents listed first; Storage object removed afterwards)
 *
 * Content is never logged; errors are reduced to stable codes.
 */

const BUCKET = "sources";

export type IntakeError =
  | "empty" | "too_long" | "too_large" | "unsupported_type" | "not_pdf" | "binary" | "not_utf8" | "no_text"
  | "pdf_unreadable" | "pdf_encrypted" | "pdf_too_many_pages" | "storage" | "db" | "rate_limited";

export type IntakeResult =
  | { ok: true; sourceId: string; duplicate: boolean; chunks: number }
  | { ok: false; error: IntakeError };

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function findBySha(ctx: Ctx, sha: string) {
  const { data } = await ctx.db.from("sources").select("id").eq("sha256", sha).maybeSingle();
  return data?.id ?? null;
}

async function chunkCount(ctx: Ctx, sourceId: string) {
  const { count } = await ctx.db.from("source_chunks").select("id", { count: "exact", head: true }).eq("source_id", sourceId);
  return count ?? 0;
}

/** Removes a half-stored source (rows cascade; the Storage object, if any, is removed too). */
async function discardSource(ctx: Ctx, sourceId: string, storagePath: string | null) {
  await ctx.db.rpc("delete_source", { p_source_id: sourceId });
  if (storagePath) await ctx.db.storage.from(BUCKET).remove([storagePath]);
}

type NewSource = {
  kind: "note" | "upload" | "chat" | "connected";
  title: string;
  mime: SourceMime;
  text: string;
  sha: string;
  byteSize: number;
  original?: { bytes: Uint8Array; name: string };
  /** Where a connected source came from, and whether a model may ever read it. */
  external?: { provider: string; connectionId: string | null; url: string | null; aiAccess: AiAccess };
};

async function storeSource(ctx: Ctx, s: NewSource): Promise<IntakeResult> {
  const existing = await findBySha(ctx, s.sha);
  // A connected original whose reading was cut short is completed: its quotes would otherwise never be found.
  // Only there: one reading of a stream runs at a time, while an upload may still be storing in another tab.
  if (existing && !s.external) return { ok: true, sourceId: existing, duplicate: true, chunks: await chunkCount(ctx, existing) };

  const chunks = chunkText(s.text);
  if (chunks.length === 0) return { ok: false, error: "no_text" };
  if (existing) {
    const { data: have, error } = await ctx.db.from("source_chunks").select("idx").eq("source_id", existing).limit(1000);
    if (error) return { ok: false, error: "db" };
    const stored = new Set(have.map((c) => c.idx));
    const missing = stored.size >= Math.min(chunks.length, 1000) ? [] : chunks.filter((c) => !stored.has(c.idx));
    for (let i = 0; i < missing.length; i += 100) {
      const ins = await ctx.db.from("source_chunks").insert(missing.slice(i, i + 100).map((c) => ({ user_id: ctx.user.id, source_id: existing, idx: c.idx, content: c.content, char_start: c.charStart, char_end: c.charEnd })));
      if (ins.error) return { ok: false, error: "db" };
    }
    return { ok: true, sourceId: existing, duplicate: true, chunks: chunks.length };
  }

  const { data: row, error } = await ctx.db
    .from("sources")
    .insert({ user_id: ctx.user.id, kind: s.kind, title: s.title, mime: s.mime, sha256: s.sha, byte_size: s.byteSize,
      ...(s.external ? { provider: s.external.provider, connection_id: s.external.connectionId, external_url: s.external.url, ai_access: s.external.aiAccess } : {}),
    })
    .select("id")
    .single();
  if (error || !row) {
    if (error?.code === "23505") {
      const id = await findBySha(ctx, s.sha); // a concurrent upload of the same content won
      if (id) return { ok: true, sourceId: id, duplicate: true, chunks: await chunkCount(ctx, id) };
    }
    return { ok: false, error: "db" };
  }
  const sourceId = row.id;

  let storagePath: string | null = null;
  if (s.original) {
    const path = `${ctx.user.id}/${sourceId}/${s.original.name}`;
    const up = await ctx.db.storage.from(BUCKET).upload(path, new Blob([new Uint8Array(s.original.bytes)], { type: s.mime }), {
      contentType: s.mime,
      // Private originals must not be cached by the Storage CDN (supabase-js defaults to max-age=3600),
      // so a deleted file is never served from a cache.
      cacheControl: "0",
      upsert: false,
    });
    if (up.error) {
      await discardSource(ctx, sourceId, null);
      return { ok: false, error: "storage" };
    }
    storagePath = path;
    const set = await ctx.db.from("sources").update({ storage_path: path }).eq("id", sourceId);
    if (set.error) {
      await discardSource(ctx, sourceId, storagePath);
      return { ok: false, error: "db" };
    }
  }

  for (let i = 0; i < chunks.length; i += 100) {
    const rows = chunks.slice(i, i + 100).map((c) => ({
      user_id: ctx.user.id, source_id: sourceId, idx: c.idx, content: c.content, char_start: c.charStart, char_end: c.charEnd,
    }));
    const ins = await ctx.db.from("source_chunks").insert(rows);
    if (ins.error) {
      await discardSource(ctx, sourceId, storagePath);
      return { ok: false, error: "db" };
    }
  }
  return { ok: true, sourceId, duplicate: false, chunks: chunks.length };
}

/** Pasted text → note source. `raw` is bounded by the caller before normalisation. */
export async function intakeText(ctx: Ctx, raw: string, title?: string): Promise<IntakeResult> {
  const text = normalizeText(raw);
  if (!text) return { ok: false, error: "empty" };
  if (text.length > INGEST_LIMITS.pasteChars) return { ok: false, error: "too_long" };
  const bytes = new TextEncoder().encode(text);
  return storeSource(ctx, {
    kind: "note",
    title: cleanTitle(title ?? "") || titleFromText(text) || "note",
    mime: "text/plain",
    text,
    sha: await sha256Hex(bytes),
    byteSize: bytes.length,
  });
}

/**
 * One imported chat part → chat source. Secrets are masked again here (the browser already
 * did; masking is idempotent), so the stored text and its hash match what the browser computed.
 */
export async function intakeChat(ctx: Ctx, raw: string, title: string): Promise<IntakeResult> {
  const text = canonicalChatText(raw);
  if (!text) return { ok: false, error: "empty" };
  if (text.length > INGEST_LIMITS.pasteChars) return { ok: false, error: "too_long" };
  const bytes = new TextEncoder().encode(text);
  return storeSource(ctx, {
    kind: "chat",
    title: cleanTitle(title) || titleFromText(text) || "chat",
    mime: "text/plain",
    text,
    sha: await sha256Hex(bytes),
    byteSize: bytes.length,
  });
}

/**
 * Text read from a connected account, or sent by an outside tool → connected source. The text is already cleaned by
 * lib/connectors and opens with its provider and name, so it never collides with an uploaded copy.
 */
export async function intakeConnected(ctx: Ctx, text: string, title: string, external: NonNullable<NewSource["external"]>): Promise<IntakeResult> {
  const bytes = new TextEncoder().encode(text);
  return storeSource(ctx, { kind: "connected", title: cleanTitle(title) || external.provider, mime: "text/plain", text, sha: await sha256Hex(bytes), byteSize: bytes.length, external });
}

/** Which of these content hashes are already stored for this user (resume of a chat import). */
export async function knownHashes(ctx: Ctx, hashes: string[]): Promise<string[] | null> {
  const out: string[] = [];
  for (let i = 0; i < hashes.length; i += 200) {
    const { data, error } = await ctx.db.from("sources").select("sha256").in("sha256", hashes.slice(i, i + 200));
    if (error) return null;
    for (const r of data ?? []) if (r.sha256) out.push(r.sha256);
  }
  return out;
}

/** Uploaded .txt/.md/.pdf → upload source, original kept in private Storage. */
export async function intakeFile(ctx: Ctx, file: File, title?: string): Promise<IntakeResult> {
  if (file.size > INGEST_LIMITS.fileBytes) return { ok: false, error: "too_large" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = checkFile(file.name, file.size, bytes);
  if (!check.ok) return { ok: false, error: check.error };

  let raw: string;
  if (check.type === "pdf") {
    const pdf = await extractPdfText(bytes);
    if (!pdf.ok) return { ok: false, error: pdf.error };
    raw = pdf.text;
  } else {
    const decoded = decodeUtf8(bytes);
    if (decoded === null) return { ok: false, error: "not_utf8" };
    raw = decoded;
  }
  const text = normalizeText(raw);
  // A PDF with no extractable text is almost always a scan (OCR is out of scope): say so.
  if (!text) return { ok: false, error: check.type === "pdf" ? "no_text" : "empty" };
  if (text.length > INGEST_LIMITS.fileTextChars) return { ok: false, error: "too_long" };

  return storeSource(ctx, {
    kind: "upload",
    title: cleanTitle(title ?? "") || titleFromFileName(file.name),
    mime: check.mime,
    text,
    sha: await sha256Hex(bytes),
    byteSize: bytes.length,
    original: { bytes, name: safeStorageName(file.name, check.type) },
  });
}

// ── Embeddings ───────────────────────────────────────────────────────────────

export type EmbedResult = { total: number; embedded: number; error?: "unavailable" | "rate_limited" | "failed" | "not_found" };

/** Embeds the source's chunks that have no embedding yet (resumable; each embedding is set once). */
export async function embedSource(ctx: Ctx, sourceId: string): Promise<EmbedResult> {
  const total = await chunkCount(ctx, sourceId);
  if (total === 0) return { total: 0, embedded: 0, error: "not_found" };
  const { data: missing, error } = await ctx.db
    .from("source_chunks")
    .select("id, content")
    .eq("source_id", sourceId)
    .is("embedding", null)
    .order("idx")
    .limit(1000);
  if (error) return { total, embedded: 0, error: "failed" };
  let todo = missing ?? [];
  let embedded = total - todo.length;
  if (todo.length === 0) return { total, embedded };
  if (!embeddingsConfigured(ctx.user.id)) return { total, embedded, error: "unavailable" };
  try {
    // Excerpts cited by a private memory stay unembedded: counted as done, never sent.
    const fence = await loadFence(ctx.db);
    const before = todo.length;
    todo = todo.filter((c) => aiAllowed(fence, { chunkId: c.id }));
    embedded += before - todo.length;
  } catch {
    return { total, embedded, error: "failed" };
  }

  for (let i = 0; i < todo.length; i += INGEST_LIMITS.embedBatch) {
    const part = todo.slice(i, i + INGEST_LIMITS.embedBatch);
    let vectors: number[][];
    try {
      vectors = await embed(ctx.db, ctx.user.id, part.map((c) => c.content));
    } catch (e) {
      return { total, embedded, error: e instanceof AiError && e.reason === "rate_limited" ? "rate_limited" : "failed" };
    }
    for (let j = 0; j < part.length; j += 8) {
      const results = await Promise.all(
        part.slice(j, j + 8).map((c, k) =>
          ctx.db.from("source_chunks").update({ embedding: toVectorLiteral(vectors[j + k]) }).eq("id", c.id).is("embedding", null),
        ),
      );
      if (results.some((r) => r.error)) return { total, embedded, error: "failed" };
      embedded += results.length;
    }
  }
  return { total, embedded };
}

// ── Review ───────────────────────────────────────────────────────────────────

type ProposalRowLite = { id: string; type: string; status: "pending" | "approved" | "rejected"; payload: Json; applied: Json | null; redacted_at: string | null };

const asObject = (v: Json | null | undefined): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

async function batchProposals(ctx: Ctx, batchId: string): Promise<ProposalRowLite[] | null> {
  const { data, error } = await ctx.db
    .from("proposals")
    .select("id, type, status, payload, applied, redacted_at")
    .eq("batch_id", batchId)
    .order("created_at")
    .order("id");
  return error ? null : ((data ?? []) as ProposalRowLite[]);
}

const lite = (rows: ProposalRowLite[]): ProposalLite[] =>
  rows.map((r) => ({ id: r.id, type: r.type, status: r.status, payload: asObject(r.payload), redacted: r.redacted_at !== null }));

export type ApproveResult = {
  /** false when nothing could be applied (the atomic step failed, or the batch is not yours). */
  ok: boolean;
  approved: number;
  failed: number;
  skipped: number;
  /** Links left pending because an endpoint memory was not approved. */
  waiting: number;
  /** Memories left pending because their end date is not after their start (fix the dates and approve again). */
  needsDates?: number;
  error?: "not_found" | "failed";
};

async function embedApprovedVersions(ctx: Ctx, versionIds: string[]) {
  if (!versionIds.length || !embeddingsConfigured(ctx.user.id)) return;
  try {
    const { data } = await ctx.db.from("memory_versions").select("id, title, content").in("id", versionIds).is("embedding", null);
    const fence = await loadFence(ctx.db);
    const rows = (data ?? []).filter((v) => v.content && aiAllowed(fence, { versionId: v.id }));
    if (!rows.length) return;
    const vectors = await embed(ctx.db, ctx.user.id, rows.map((v) => `${v.title ?? ""}\n${v.content}`));
    await Promise.all(rows.map((v, i) => ctx.db.from("memory_versions").update({ embedding: toVectorLiteral(vectors[i]) }).eq("id", v.id).is("embedding", null)));
  } catch {
    // Best effort: approved memories stay searchable lexically without an embedding.
  }
}

/**
 * One "Approve selected" action. Order: (1) one atomic approve_batch for unedited
 * memories and links between existing memories — if it fails, nothing was applied and we stop;
 * (2) approve_proposal with the edited payload for each edited memory; (3) links that point at
 * memories proposed in this batch, with ids resolved from step 1–2 results. Every RPC is
 * idempotent, so repeating the action after a partial failure is safe. Failures are counted and
 * returned, never hidden.
 */
export async function approveSelected(ctx: Ctx, batchId: string, selected: string[], edits: Record<string, unknown>): Promise<ApproveResult> {
  const rows = await batchProposals(ctx, batchId);
  if (!rows || rows.length === 0) return { ok: false, approved: 0, failed: 0, skipped: 0, waiting: 0, error: "not_found" };
  const plan = planApproval(lite(rows), selected, edits);
  const needsDates = plan.skipped.filter((x) => x.reason === "invalid_period").length;
  const result: ApproveResult = { ok: true, approved: 0, failed: 0, skipped: plan.skipped.length - needsDates, waiting: 0, needsDates };
  const newVersions: string[] = [];
  const collect = (applied: Json | null | undefined) => {
    const v = asObject(applied).version_id;
    if (typeof v === "string") newVersions.push(v);
  };

  // Dream batches (merges + links between existing memories) are applied item by item, in the
  // order they were proposed: one merge that can no longer apply (a memory merged or
  // deleted meanwhile) must not block the rest. Every outcome is counted and reported.
  const { data: origin } = await ctx.db.from("review_batches").select("origin").eq("id", batchId).maybeSingle();
  if (plan.batch.length && (origin?.origin === "dream" || origin?.origin === "connector")) {
    const order = new Map(rows.map((r, i) => [r.id, i]));
    for (const id of [...plan.batch].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))) {
      const { data, error } = await ctx.db.rpc("approve_proposal", { p_proposal_id: id });
      if (error) result.failed++;
      else {
        result.approved++;
        collect(data);
      }
    }
  } else if (plan.batch.length) {
    const { data, error } = await ctx.db.rpc("approve_batch", { p_batch_id: batchId, p_only: plan.batch });
    if (error) return { ok: false, approved: 0, failed: plan.batch.length, skipped: result.skipped, waiting: 0, error: "failed" };
    for (const r of data ?? []) collect(r.applied);
    result.approved += (data ?? []).length;
  }
  for (const e of plan.edited) {
    const { data, error } = await ctx.db.rpc("approve_proposal", { p_proposal_id: e.id, p_edited_payload: e.payload as Json });
    if (error) result.failed++;
    else {
      result.approved++;
      collect(data);
    }
  }
  if (plan.deferredLinks.length) {
    const fresh = (await batchProposals(ctx, batchId)) ?? [];
    const memoryIdByProposal = new Map<string, string>();
    for (const r of fresh) {
      const m = asObject(r.applied).memory_id;
      if (r.type === "memory" && r.status === "approved" && typeof m === "string") memoryIdByProposal.set(r.id, m);
    }
    for (const id of plan.deferredLinks) {
      const row = fresh.find((r) => r.id === id);
      if (row && row.status !== "pending") {
        // Decided meanwhile (another tab, or a repeated action): nothing to do, not "waiting".
        result.skipped++;
        continue;
      }
      const resolved = row && row.status === "pending" ? resolveLinkPayload(asObject(row.payload), memoryIdByProposal) : null;
      if (!resolved) {
        result.waiting++;
        continue;
      }
      const { error } = await ctx.db.rpc("approve_proposal", { p_proposal_id: id, p_edited_payload: resolved as Json });
      if (error) result.failed++;
      else result.approved++;
    }
  }
  await embedApprovedVersions(ctx, newVersions);
  return result;
}

/** Rejects the given pending proposals of one batch, plus links that depended on them. */
export async function rejectProposals(ctx: Ctx, batchId: string, ids: string[]): Promise<{ ok: boolean; rejected: number }> {
  const rows = await batchProposals(ctx, batchId);
  if (!rows) return { ok: false, rejected: 0 };
  const only = planRejection(lite(rows), ids);
  if (!only.length) return { ok: true, rejected: 0 };
  const { data, error } = await ctx.db.rpc("reject_batch", { p_batch_id: batchId, p_only: only });
  return error ? { ok: false, rejected: 0 } : { ok: true, rejected: data ?? 0 };
}

// ── Deletion ─────────────────────────────────────────────────────────────────

export type Dependent = { memoryId: string; title: string | null; via: string[] };

/** Approved, current memories that will lose provenance or evidence when the source is deleted. */
export async function sourceDependents(ctx: Ctx, sourceId: string): Promise<Dependent[] | null> {
  const { data, error } = await ctx.db.rpc("source_dependents", { p_source_id: sourceId });
  if (error) return null;
  const byMemory = new Map<string, Set<string>>();
  for (const r of data ?? []) byMemory.set(r.memory_id, (byMemory.get(r.memory_id) ?? new Set()).add(r.via));
  if (!byMemory.size) return [];
  const { data: versions } = await ctx.db
    .from("memory_versions")
    .select("memory_id, title, sys_from")
    .in("memory_id", [...byMemory.keys()])
    .is("sys_to", null)
    .order("sys_from", { ascending: false });
  const titles = new Map<string, string | null>();
  for (const v of versions ?? []) if (!titles.has(v.memory_id)) titles.set(v.memory_id, v.title);
  return [...byMemory].map(([memoryId, via]) => ({ memoryId, title: titles.get(memoryId) ?? null, via: [...via] }));
}

export type DeleteResult = { ok: boolean; storageRemoved: boolean | null; error?: "not_found" | "failed" };

/**
 * Deletes a source: the database removes chunks, embeddings and evidence and redacts proposals
 * and other derived copies (migration 0600); pending proposals of its review batches are then
 * rejected and the batches removed; finally the original is removed from Storage.
 * storageRemoved is null when there was no stored original, false when removal failed.
 */
export async function deleteSource(ctx: Ctx, sourceId: string): Promise<DeleteResult> {
  const { data: batches } = await ctx.db.from("review_batches").select("id").eq("source_id", sourceId);
  const { data: path, error } = await ctx.db.rpc("delete_source", { p_source_id: sourceId });
  if (error) return { ok: false, storageRemoved: null, error: error.code === "P0002" ? "not_found" : "failed" };
  for (const b of batches ?? []) {
    await ctx.db.rpc("reject_batch", { p_batch_id: b.id });
    await ctx.db.from("review_batches").delete().eq("id", b.id);
  }
  if (!path) return { ok: true, storageRemoved: null };
  const removed = await ctx.db.storage.from(BUCKET).remove([path]);
  return { ok: true, storageRemoved: !removed.error && (removed.data?.length ?? 0) > 0 };
}
