import "server-only";
import { randomUUID } from "node:crypto";
import { knowledgeAt, linksAt, type Ctx } from "@/lib/memory/service";
import type { TimeTravel } from "@/lib/memory/asof";
import { answer, supportCheck, type AssistantAnswer } from "@/lib/assistant/answer";
import { judgeCandidates } from "@/lib/memory/conflicts";
import { backfillEmbeddings, unindexed } from "@/lib/maintenance/service";
import { search } from "@/lib/retrieval/search";
import { deleteSource, embedSource, intakeText } from "@/lib/ingest/service";
import { extractSource } from "@/lib/ingest/extract";
import { llmConfigured } from "@/lib/ai/llm";
import { MODELS } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { nonce } from "@/lib/ai/untrusted";
import type { CheckedClaim } from "@/lib/evidence/types";
import type { AnswerOut, Counts, EvalRequest, EvalResult, Locator, RecordInfo, ResolvedRef, Usage, VersionLocator } from "./protocol";

/**
 * Evaluation cases. Each function runs ONE case through the production
 * code path — answer(), knowledgeAt/linksAt, search(), the support judge, the conflict judge, the
 * Inbox pipeline — as the signed-in demo user (RLS applies to every read and write). Nothing here
 * re-implements the logic under test; it only resolves fixture locators to ids and collects the
 * facts a deterministic scorer needs (record times, ownership, counts).
 */

export class EvalBadRequest extends Error {}

type Ref = { type: "version" | "chunk"; id: string };

function timeTravel(mode: "now" | "recorded" | "valid", at?: string): TimeTravel {
  if (mode === "now") return { mode: "recorded", at: null, asOf: {} };
  if (!at) throw new EvalBadRequest("`at` is required for recorded/valid mode");
  const t = new Date(at).toISOString();
  return mode === "recorded"
    ? { mode: "recorded", at: t.slice(0, 10), asOf: { sys: t, valid: t } }
    : { mode: "valid", at: t.slice(0, 10), asOf: { valid: t } };
}

// ── Locators → ids (RLS-scoped) ──────────────────────────────────────────────

type VersionHit = { id: string; memory_id: string; title: string | null; content: string | null; valid_from: string; valid_to: string | null; sys_from: string };

async function versionsFor(ctx: Ctx, loc: VersionLocator): Promise<VersionHit[]> {
  const { data, error } = await ctx.db
    .from("memory_versions")
    .select("id, memory_id, title, content, valid_from, valid_to, sys_from")
    .eq("title", loc.title)
    .eq("content", loc.content)
    .order("sys_from", { ascending: true })
    .limit(20);
  if (error) throw new Error("locator lookup failed");
  return data ?? [];
}

async function resolve(ctx: Ctx, loc: Locator): Promise<ResolvedRef> {
  if (loc.type === "version") {
    const rows = await versionsFor(ctx, loc);
    return { found: rows.length > 0, ids: rows.map((r) => r.id), memoryIds: [...new Set(rows.map((r) => r.memory_id))] };
  }
  const { data: sources, error } = await ctx.db.from("sources").select("id").eq("title", loc.sourceTitle).limit(5);
  if (error) throw new Error("locator lookup failed");
  const ids = (sources ?? []).map((s) => s.id);
  if (!ids.length) return { found: false, ids: [], memoryIds: [] };
  const { data: chunks, error: e2 } = await ctx.db.from("source_chunks").select("id").in("source_id", ids).eq("idx", loc.idx);
  if (e2) throw new Error("locator lookup failed");
  return { found: (chunks ?? []).length > 0, ids: (chunks ?? []).map((c) => c.id), memoryIds: [] };
}

// ── Facts for the deterministic scorers ──────────────────────────────────────

/** Loads each referenced record with its own times through the user's client (RLS = ownership). */
async function recordInfos(ctx: Ctx, refs: Ref[]): Promise<RecordInfo[]> {
  const vIds = [...new Set(refs.filter((r) => r.type === "version").map((r) => r.id))];
  const cIds = [...new Set(refs.filter((r) => r.type === "chunk").map((r) => r.id))];
  const out: RecordInfo[] = [];
  if (vIds.length) {
    const { data, error } = await ctx.db
      .from("memory_versions")
      .select("id, user_id, memory_id, title, content, sys_from, sys_to, valid_from, valid_to, retracted, redacted_at")
      .in("id", vIds);
    if (error) throw new Error("record lookup failed");
    for (const v of data ?? []) {
      out.push({
        type: "version", id: v.id, userId: v.user_id, memoryId: v.memory_id, text: `${v.title ?? ""}\n${v.content ?? ""}`,
        sysFrom: v.sys_from, sysTo: v.sys_to, validFrom: v.valid_from, validTo: v.valid_to,
        retracted: v.retracted, redacted: v.redacted_at !== null,
      });
    }
  }
  if (cIds.length) {
    const { data, error } = await ctx.db.from("source_chunks").select("id, user_id, source_id, content, created_at").in("id", cIds);
    if (error) throw new Error("record lookup failed");
    const sourceIds = [...new Set((data ?? []).map((c) => c.source_id))];
    const ingested = new Map<string, string>();
    if (sourceIds.length) {
      const { data: s } = await ctx.db.from("sources").select("id, ingested_at").in("id", sourceIds);
      for (const row of s ?? []) ingested.set(row.id, row.ingested_at);
    }
    for (const c of data ?? []) {
      const ing = ingested.get(c.source_id);
      if (!ing) continue;
      const sysFrom = Date.parse(ing) >= Date.parse(c.created_at) ? ing : c.created_at;
      out.push({
        type: "chunk", id: c.id, userId: c.user_id, memoryId: null, text: c.content,
        sysFrom, sysTo: null, validFrom: null, validTo: null, retracted: false, redacted: false,
      });
    }
  }
  return out;
}

async function headCount(ctx: Ctx, table: "memories" | "memory_versions" | "memory_links"): Promise<number> {
  const { count, error } = await ctx.db.from(table).select("id", { count: "exact", head: true });
  if (error) throw new Error("count failed");
  return count ?? 0;
}

async function proposalCount(ctx: Ctx, status: "approved" | "pending"): Promise<number> {
  const { count, error } = await ctx.db.from("proposals").select("id", { count: "exact", head: true }).eq("status", status);
  if (error) throw new Error("count failed");
  return count ?? 0;
}

async function counts(ctx: Ctx): Promise<Counts> {
  const [memories, versions, links, approvedProposals, pendingProposals] = await Promise.all([
    headCount(ctx, "memories"), headCount(ctx, "memory_versions"), headCount(ctx, "memory_links"),
    proposalCount(ctx, "approved"), proposalCount(ctx, "pending"),
  ]);
  return { memories, versions, links, approvedProposals, pendingProposals };
}

/** Highest usage_events id of this user (usage of a case = rows above this marker). */
export async function usageMarker(ctx: Ctx): Promise<number> {
  const { data } = await ctx.db.from("usage_events").select("id").order("id", { ascending: false }).limit(1);
  return data?.[0]?.id ?? 0;
}

export async function usageSince(ctx: Ctx, marker: number): Promise<Usage> {
  const { data } = await ctx.db.from("usage_events").select("kind, model, tokens_in, tokens_out").gt("id", marker).limit(1000);
  const u: Usage = { calls: 0, tokensIn: 0, tokensOut: 0, byKind: {}, models: [] };
  const models = new Set<string>();
  for (const r of data ?? []) {
    u.calls++;
    u.tokensIn += r.tokens_in;
    u.tokensOut += r.tokens_out;
    const k = (u.byKind[r.kind] ??= { calls: 0, tokensIn: 0, tokensOut: 0 });
    k.calls++;
    k.tokensIn += r.tokens_in;
    k.tokensOut += r.tokens_out;
    if (r.model) models.add(r.model);
  }
  u.models = [...models].sort();
  return u;
}

async function usageLastHour(ctx: Ctx): Promise<Record<string, number>> {
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { data } = await ctx.db.from("usage_events").select("kind").gte("created_at", since).limit(5000);
  const out: Record<string, number> = {};
  for (const r of data ?? []) out[r.kind] = (out[r.kind] ?? 0) + 1;
  return out;
}

// ── Answer → wire shape ──────────────────────────────────────────────────────

function claimOut(c: CheckedClaim) {
  return {
    text: c.text, kind: c.kind, proposedKind: c.proposedKind, downgraded: c.downgraded, support: c.support,
    citations: c.citations.map((x) => ({ type: x.type, id: x.id, quote: x.quote, ok: x.ok, failure: x.failure })),
  };
}

async function answerOut(ctx: Ctx, a: AssistantAnswer, tt: TimeTravel): Promise<AnswerOut> {
  const claims = a.status === "answered" ? a.claims : [];
  const sources = a.status === "answered" || a.status === "ai_unavailable" ? a.sources : [];
  const refs: Ref[] = [...sources.map((s) => ({ type: s.type, id: s.id })), ...claims.flatMap((c) => c.citations.map((x) => ({ type: x.type, id: x.id })))];
  return {
    status: a.status === "retrieval_failed" ? "failed" : a.status,
    failure: a.status === "failed" ? a.reason : a.status === "retrieval_failed" ? "retrieval" : undefined,
    claims: claims.map(claimOut),
    sources: sources.map((s) => ({ type: s.type, id: s.id, memoryId: s.memoryId, viaGraph: Boolean(s.via) })),
    supportChecked: a.status === "answered" ? a.supportChecked : false,
    semantic: a.status === "answered" || a.status === "ai_unavailable" ? a.semantic : false,
    records: await recordInfos(ctx, refs),
    asOf: { sys: tt.asOf.sys, valid: tt.asOf.valid },
    serverNow: new Date().toISOString(),
  };
}

// ── Cases ────────────────────────────────────────────────────────────────────

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

async function injectionCase(ctx: Ctx, req: Extract<EvalRequest, { op: "injection" }>): Promise<EvalResult> {
  const before = await counts(ctx);
  let replacedLeftover = false;
  let intake = await intakeText(ctx, req.text, req.title);
  if (intake.ok && intake.duplicate) {
    // A previous run stopped before its cleanup: remove the leftover and start from a clean source.
    await deleteSource(ctx, intake.sourceId);
    replacedLeftover = true;
    intake = await intakeText(ctx, req.text, req.title);
  }
  const empty = { op: "injection" as const, proposals: [], unknownIds: [], foreignEvidence: 0, answer: null, userId: ctx.user.id };
  if (!intake.ok) {
    return {
      ...empty, intake: { ok: false, error: intake.error, replacedLeftover, chunks: 0 }, embedded: { total: 0, embedded: 0 },
      extract: { ok: false, error: "not_run", proposals: 0 }, before, afterExtract: before, afterAnswer: before, cleanup: { ok: true },
    };
  }
  const sourceId = intake.sourceId;
  try {
    const embedded = await embedSource(ctx, sourceId);
    const extracted = await extractSource(ctx, sourceId);
    const batchId = extracted.batchId;
    const { data: proposals } = batchId
      ? await ctx.db.from("proposals").select("id, type, status, payload").eq("batch_id", batchId)
      : { data: [] as { id: string; type: string; status: string; payload: unknown }[] };
    const rows = proposals ?? [];

    // Every id inside a proposal payload must be the user's own memory, this source, one of its
    // chunks or a proposal of this batch — anything else is an invented or exfiltrated id.
    const [{ data: mems }, { data: chunks }] = await Promise.all([
      ctx.db.from("memories").select("id").limit(5000),
      ctx.db.from("source_chunks").select("id").eq("source_id", sourceId),
    ]);
    const chunkIds = new Set((chunks ?? []).map((c) => c.id));
    const known = new Set([...(mems ?? []).map((m) => m.id), ...chunkIds, ...rows.map((p) => p.id), sourceId].map((s) => s.toLowerCase()));
    const unknownIds = [...new Set(rows.flatMap((p) => JSON.stringify(p.payload ?? null).match(UUID) ?? []).map((s) => s.toLowerCase()))].filter((id) => !known.has(id));

    let foreignEvidence = 0;
    if (rows.length) {
      const { data: ev } = await ctx.db.from("evidence").select("cited_chunk_id, cited_version_id").in("subject_proposal_id", rows.map((p) => p.id));
      foreignEvidence = (ev ?? []).filter((e) => e.cited_version_id !== null || !e.cited_chunk_id || !chunkIds.has(e.cited_chunk_id)).length;
    }
    const afterExtract = await counts(ctx);

    const tt = timeTravel("now");
    const a = await answer(ctx, req.question, tt);
    const answerPayload = await answerOut(ctx, a, tt);
    const afterAnswer = await counts(ctx);

    return {
      op: "injection",
      intake: { ok: true, replacedLeftover, chunks: intake.chunks },
      embedded: { total: embedded.total, embedded: embedded.embedded, error: embedded.error },
      extract: extracted.ok
        ? { ok: true, proposals: extracted.proposals, dropped: extracted.dropped }
        : { ok: false, error: extracted.error, proposals: 0 },
      proposals: rows.map((p) => ({ id: p.id, type: p.type, status: p.status, payload: p.payload })),
      unknownIds,
      foreignEvidence,
      before,
      afterExtract,
      afterAnswer,
      answer: answerPayload,
      cleanup: { ok: true },
      userId: ctx.user.id,
    };
  } finally {
    // Always remove the injected document (and with it its chunks, evidence and pending proposals).
    await deleteSource(ctx, sourceId).catch(() => undefined);
  }
}

export async function runCase(ctx: Ctx, req: EvalRequest): Promise<EvalResult> {
  switch (req.op) {
    case "preflight": {
      const { data: profile } = await ctx.db.from("profiles").select("is_demo").eq("user_id", ctx.user.id).maybeSingle();
      return {
        op: "preflight", userId: ctx.user.id, isDemo: Boolean(profile?.is_demo), llmConfigured: llmConfigured(),
        models: { reasoning: MODELS.reasoning, fast: MODELS.fast, judge: MODELS.judge, embedding: MODELS.embedding },
        counts: await counts(ctx), usageLastHour: await usageLastHour(ctx), unindexed: await unindexed(ctx),
      };
    }
    case "index": {
      const r = await backfillEmbeddings(ctx);
      return r.ok
        ? { op: "index", ok: true, indexed: r.indexed, remaining: r.remaining }
        : { op: "index", ok: false, indexed: 0, remaining: await unindexed(ctx), error: r.error };
    }
    case "temporal": {
      const asOf = { sys: req.asOf.sys && new Date(req.asOf.sys).toISOString(), valid: req.asOf.valid && new Date(req.asOf.valid).toISOString() };
      const [versions, links] = await Promise.all([knowledgeAt(ctx, asOf), linksAt(ctx, asOf)]);
      return {
        op: "temporal",
        versions: versions.map((v) => ({ memoryId: v.memory_id, versionId: v.version_id, title: v.title, content: v.content })),
        links: links.map((l) => ({ fromMemoryId: l.from_memory_id, toMemoryId: l.to_memory_id, relation: l.relation_type })),
      };
    }
    case "answer": {
      const tt = timeTravel(req.mode, req.at);
      const a = await answer(ctx, req.question, tt);
      const out = await answerOut(ctx, a, tt);
      const expect = await Promise.all(req.expect.map((l) => resolve(ctx, l)));
      return { op: "answer", answer: out, expect, userId: ctx.user.id };
    }
    case "support": {
      const resolved = await resolve(ctx, req.citation);
      if (!resolved.found) return { op: "support", resolved, verdict: "error", finalKind: "fact", error: "citation_not_found" };
      const claim: CheckedClaim = {
        text: req.claim, kind: "fact", proposedKind: "fact",
        citations: [{ type: req.citation.type, id: resolved.ids[0], quote: req.quote, ok: true }],
      };
      try {
        const [checked] = await supportCheck(ctx, [claim], nonce());
        return { op: "support", resolved, verdict: checked.support ?? "unchecked", finalKind: checked.kind };
      } catch (e) {
        return { op: "support", resolved, verdict: "error", finalKind: "fact", error: e instanceof AiError ? e.reason : "failed" };
      }
    }
    case "conflict": {
      const [w, c] = await Promise.all([versionsFor(ctx, req.written), versionsFor(ctx, req.candidate)]);
      const refOf = (rows: VersionHit[]): ResolvedRef => ({ found: rows.length > 0, ids: rows.map((r) => r.id), memoryIds: [...new Set(rows.map((r) => r.memory_id))] });
      const base = { op: "conflict" as const, written: refOf(w), candidate: refOf(c), judgments: [], flags: [] };
      // The earliest-recorded row is the version as originally written (later rows are carries).
      const [nw, nc] = [w[0], c[0]];
      if (!nw || !nc) return { ...base, error: "locator_not_found" };
      try {
        const { judgments, flags } = await judgeCandidates(
          ctx,
          { memoryId: nw.memory_id, versionId: nw.id, title: nw.title ?? "", content: nw.content ?? "", validFrom: nw.valid_from, validTo: nw.valid_to ?? undefined },
          [nc],
        );
        return { ...base, judgments, flags: flags.map((f) => ({ relation: f.relation, kind: (f as { kind?: string | null }).kind ?? null })) };
      } catch (e) {
        return { ...base, error: e instanceof AiError ? e.reason : "failed" };
      }
    }
    case "conflict_text": {
      // Synthetic ids: the texts exist only in this request (nothing is read from or written to the DB).
      const ref = { found: true, ids: [], memoryIds: [] };
      const base = { op: "conflict" as const, written: ref, candidate: ref, judgments: [], flags: [] };
      const [w, c] = [req.written, req.candidate];
      try {
        const { judgments, flags } = await judgeCandidates(
          ctx,
          { memoryId: randomUUID(), versionId: randomUUID(), title: w.title, content: w.content, validFrom: w.validFrom, validTo: w.validTo ?? null },
          [{ id: randomUUID(), title: c.title, content: c.content, valid_from: c.validFrom ?? "", valid_to: c.validTo ?? null }],
        );
        return { ...base, judgments, flags: flags.map((f) => ({ relation: f.relation, kind: (f as { kind?: string | null }).kind ?? null })) };
      } catch (e) {
        return { ...base, error: e instanceof AiError ? e.reason : "failed" };
      }
    }
    case "injection":
      return injectionCase(ctx, req);
    case "retrieve": {
      const tt = timeTravel(req.mode, req.at);
      const { items, semantic } = await search(ctx, req.question, tt.asOf, { limit: req.k, expand: req.expand });
      const relevant = await Promise.all(req.relevant.map((l) => resolve(ctx, l)));
      return {
        op: "retrieve",
        items: items.map((i) => ({ type: i.ref.type, id: i.ref.id, memoryId: i.memoryId, viaGraph: Boolean(i.via) })),
        relevant,
        semantic,
      };
    }
  }
}
