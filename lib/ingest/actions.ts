"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { context } from "@/lib/memory/service";
import { INGEST_LIMITS } from "./limits";
import { CHAT_BATCH, chatCapacity } from "./chat-batch";
import { storedConversation } from "./chatgpt";
import * as ingest from "./service";
import { extractSource, type ExtractResult } from "./extract";

/**
 * Server actions for the Knowledge Inbox. Each one re-verifies the session (context() →
 * requireUser), validates its input with zod and size limits, and returns a narrow, serialisable
 * result. The pipeline is split into steps the client runs in order (intake → embed → extract), so
 * each request stays short and a failed step can be retried without redoing the others.
 */

const uuid = z.string().uuid();

/** New sources per user per hour (storage/DB growth bound; each source also drives embeddings). */
const INTAKE_PER_HOUR = 30;

export async function intakeAction(fd: FormData): Promise<ingest.IntakeResult> {
  const ctx = await context();
  // Chat imports and connected accounts have their own bounds and never count here.
  const { count, error: countErr } = await ctx.db
    .from("sources")
    .select("id", { count: "exact", head: true })
    .not("kind", "in", "(chat,connected)")
    .gte("ingested_at", new Date(Date.now() - 3_600_000).toISOString());
  if (countErr) return { ok: false, error: "db" };
  if ((count ?? 0) >= INTAKE_PER_HOUR) return { ok: false, error: "rate_limited" };
  const titleRaw = fd.get("title");
  const title = typeof titleRaw === "string" ? titleRaw.slice(0, INGEST_LIMITS.titleChars * 2) : undefined;
  const file = fd.get("file");
  let result: ingest.IntakeResult;
  if (file instanceof File && file.size > 0) {
    result = await ingest.intakeFile(ctx, file, title);
  } else {
    const text = fd.get("text");
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "empty" };
    // Bound the work before normalisation; the precise limit is applied to the normalised text.
    if (text.length > INGEST_LIMITS.pasteChars * 2) return { ok: false, error: "too_long" };
    result = await ingest.intakeText(ctx, text, title);
  }
  if (result.ok) refresh();
  return result;
}

const chatBatchSchema = z
  .array(z.object({ title: z.string().max(INGEST_LIMITS.titleChars * 2), text: z.string().min(1).max(INGEST_LIMITS.pasteChars * 2) }))
  .min(1)
  .max(CHAT_BATCH.items)
  .refine((a) => a.reduce((s, p) => s + p.text.length + p.title.length, 0) <= CHAT_BATCH.chars, "too large");

export type ChatBatchResult =
  | { ok: true; results: ({ ok: true; duplicate: boolean } | { ok: false; error: ingest.IntakeError | "rate_limited" })[] }
  | { ok: false; error: "invalid" | "rate_limited" | "db" };

/**
 * Stores up to CHAT_BATCH.items chat parts as chat sources in one request. Idempotent by
 * content hash; parts beyond the hourly/daily bound come back as "rate_limited" so the client stops
 * and resumes later. No model call, no embedding.
 */
export async function importChatBatchAction(input: unknown): Promise<ChatBatchResult> {
  const parsed = chatBatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const ctx = await context();
  const since = (ms: number) =>
    ctx.db.from("sources").select("id", { count: "exact", head: true }).eq("kind", "chat").gte("ingested_at", new Date(Date.now() - ms).toISOString());
  const [hour, day] = await Promise.all([since(3_600_000), since(86_400_000)]);
  if (hour.error || day.error) return { ok: false, error: "db" };
  const room = chatCapacity(parsed.data.length, hour.count ?? 0, day.count ?? 0);
  if (room === 0) return { ok: false, error: "rate_limited" };
  // Up to 5 parts in parallel; a slice never starts more parts than the bound still allows, so the
  // hourly/daily caps hold exactly (duplicates do not count against them).
  const results: Extract<ChatBatchResult, { ok: true }>["results"] = [];
  let stored = 0;
  let i = 0;
  while (i < parsed.data.length) {
    const take = Math.min(5, room - stored, parsed.data.length - i);
    if (take <= 0) break;
    const slice = parsed.data.slice(i, i + take);
    const out = await Promise.all(slice.map((part) => ingest.intakeChat(ctx, part.text, part.title)));
    for (const r of out) {
      if (r.ok) {
        if (!r.duplicate) stored++;
        results.push({ ok: true, duplicate: r.duplicate });
      } else results.push({ ok: false, error: r.error });
    }
    i += take;
  }
  while (results.length < parsed.data.length) results.push({ ok: false, error: "rate_limited" });
  if (results.some((r) => r.ok && !r.duplicate)) refresh();
  return { ok: true, results };
}

/** Resume support: which of these content hashes are already stored for this account. */
export async function knownChatHashesAction(input: unknown): Promise<{ ok: boolean; known: string[] }> {
  const parsed = z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(CHAT_BATCH.hashes).safeParse(input);
  if (!parsed.success) return { ok: false, known: [] };
  const ctx = await context();
  const known = await ingest.knownHashes(ctx, parsed.data);
  return known ? { ok: true, known } : { ok: false, known: [] };
}

/** Which conversations are stored already, and up to when: read from the head of each stored copy. */
export async function storedChatsAction(): Promise<{ ok: boolean; until: Record<string, string> }> {
  const ctx = await context();
  const until: Record<string, string> = {};
  for (let at = 0; ; at += 1000) {
    const { data, error } = await ctx.db.from("source_chunks").select("id, content, sources!inner(kind)").eq("idx", 0).eq("sources.kind", "chat").order("id").range(at, at + 999);
    if (error) return { ok: false, until: {} };
    for (const c of data) {
      const s = storedConversation(c.content);
      if (s && !(Date.parse(until[s.key] ?? "") >= Date.parse(s.until))) until[s.key] = s.until;
    }
    if (data.length < 1000) return { ok: true, until };
  }
}

export async function embedAction(sourceId: string): Promise<ingest.EmbedResult> {
  if (!uuid.safeParse(sourceId).success) return { total: 0, embedded: 0, error: "not_found" };
  const result = await ingest.embedSource(await context(), sourceId);
  refresh();
  return result;
}

export async function extractAction(sourceId: string): Promise<ExtractResult> {
  if (!uuid.safeParse(sourceId).success) return { ok: false, error: "not_found" };
  const result = await extractSource(await context(), sourceId);
  refresh();
  return result;
}

const approveSchema = z.object({
  batchId: uuid,
  selected: z.array(uuid).max(100),
  // Shapes are validated per item by memoryEditSchema in planApproval.
  edits: z.record(uuid, z.unknown()).refine((r) => Object.keys(r).length <= 100),
});

export async function approveAction(input: { batchId: string; selected: string[]; edits: Record<string, unknown> }): Promise<ingest.ApproveResult> {
  const parsed = approveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, approved: 0, failed: 0, skipped: 0, waiting: 0, error: "not_found" };
  const result = await ingest.approveSelected(await context(), parsed.data.batchId, parsed.data.selected, parsed.data.edits);
  refresh();
  return result;
}

const rejectSchema = z.object({ batchId: uuid, ids: z.array(uuid).max(100) });

export async function rejectAction(input: { batchId: string; ids: string[] }): Promise<{ ok: boolean; rejected: number }> {
  const parsed = rejectSchema.safeParse(input);
  if (!parsed.success) return { ok: false, rejected: 0 };
  const result = await ingest.rejectProposals(await context(), parsed.data.batchId, parsed.data.ids);
  refresh();
  return result;
}

export async function dependentsAction(sourceId: string): Promise<{ ok: boolean; dependents: ingest.Dependent[] }> {
  if (!uuid.safeParse(sourceId).success) return { ok: false, dependents: [] };
  const deps = await ingest.sourceDependents(await context(), sourceId);
  return deps ? { ok: true, dependents: deps } : { ok: false, dependents: [] };
}

/** Destructive: requires the explicit confirmation token the confirm step sends. */
export async function deleteSourceAction(input: { sourceId: string; confirm: string }): Promise<ingest.DeleteResult> {
  if (!uuid.safeParse(input.sourceId).success || input.confirm !== "delete") return { ok: false, storageRemoved: null, error: "failed" };
  const result = await ingest.deleteSource(await context(), input.sourceId);
  refresh();
  return result;
}
