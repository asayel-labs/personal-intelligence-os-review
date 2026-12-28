import "server-only";
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { Ctx } from "@/lib/memory/service";
import { llmConfigured, structured } from "@/lib/ai/llm";
import { MODELS } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { embed, embeddingsConfigured } from "@/lib/ai/embeddings";
import { aiAllowed, loadFence } from "@/lib/ai/privacy";
import { nonce as newNonce } from "@/lib/ai/untrusted";
import { judgeConflicts } from "@/lib/memory/conflicts";
import { loadCitedRecords } from "@/lib/evidence/records";
import { validateClaims } from "@/lib/evidence/validate";
import { supportCheck } from "@/lib/assistant/answer";
import type { CheckedClaim } from "@/lib/evidence/types";
import type { Json, KnowledgeAtRow } from "@/lib/supabase/types";
import type { Locale } from "@/lib/i18n/config";
import {
  DREAM_STEPS, JUDGED_LOOKBACK_RUNS, LIMITS, MAX_CALLS, STALE_DAYS, STEP_CALLS, blockedPairs, bridgeCandidates, coCitedPairs, digestInput,
  duplicateCandidates, exhaustedRun, initialStats, judgedPairs, knowledgeGaps, leaseFree, parseStats, parseVector, pendingMergeMembers, reusableDigest,
  staleDecisions, versionPairKey,
  type CoCitedPair, type DreamItem, type DreamStats, type DreamStep, type LinkLite, type Pair, type StepStat,
} from "./plan";
import {
  DIGEST_SUPPORT_RULE, PROMPT_VERSION, groundDigest,
  bridgeSchema, bridgesPrompt, bridgesSystem, digestDates, digestPrompt, digestSchema, digestSystem, duplicateSchema, duplicatesPrompt, duplicatesSystem,
  linkPayload, mergePayload, selectBridges, selectMerges, type BridgePromptPair, type PromptMemory,
} from "./prompts";

/**
 * Dream runner (ARCHITECTURE §8). A run is a `dream_runs` row whose `stats` (ids and counts only)
 * is the whole state machine: one server-action call runs exactly one of the six steps and
 * persists its outcome, so no request is long and a closed tab loses nothing ("Continue" resumes).
 *
 * One runner per run without a schema change: before a step, the caller claims a lease by a
 * compare-and-swap on `stats.rev` (PostgREST `update … where stats->>rev = n`); the step's result
 * is written with the same CAS, so a runner whose lease expired cannot overwrite a newer state.
 *
 * Writes of a run: dream_runs; review_batches + proposals + their evidence rows
 * (steps 1–2); conflicts via flag_conflict (step 3, detections); one conversation + message + its
 * evidence rows for the digest (step 6). Never memory_versions or memory_links: those change only
 * when the user approves a proposal. tests/unit/dream.test.ts pins this write surface.
 */
const LEASE_SECONDS = 330; // ≥ the page's maxDuration (300 s)
const STALE_RUN_MINUTES = 30;
export const RUNS_PER_HOUR = 6;
const RECENT_DAYS = 90;

// ── Start ────────────────────────────────────────────────────────────────────

export type StartResult = { ok: true; runId: string; resumed: boolean } | { ok: false; error: "rate_limited" | "failed" };

export async function startRun(ctx: Ctx): Promise<StartResult> {
  const now = Date.now();
  // A run left "running" long ago (tab closed mid-run) is closed; its partial results stay readable.
  await ctx.db
    .from("dream_runs")
    .update({ status: "aborted", finished_at: new Date(now).toISOString() })
    .eq("status", "running")
    .lt("created_at", new Date(now - STALE_RUN_MINUTES * 60_000).toISOString());

  const { data: open, error: openErr } = await ctx.db.from("dream_runs").select("id").eq("status", "running").order("created_at", { ascending: false }).limit(1);
  if (openErr) return { ok: false, error: "failed" };
  if (open?.[0]) return { ok: true, runId: open[0].id, resumed: true };

  const { count, error: countErr } = await ctx.db
    .from("dream_runs")
    .select("id", { count: "exact", head: true })
    .gte("created_at", new Date(now - 3_600_000).toISOString());
  if (countErr) return { ok: false, error: "failed" };
  if ((count ?? 0) >= RUNS_PER_HOUR) return { ok: false, error: "rate_limited" };

  const { data, error } = await ctx.db
    .from("dream_runs")
    .insert({ user_id: ctx.user.id, status: "running", stats: initialStats() as unknown as Json })
    .select("id")
    .single();
  if (error || !data) return { ok: false, error: "failed" };
  return { ok: true, runId: data.id, resumed: false };
}

// ── Advance: one step per call ───────────────────────────────────────────────

export type AdvanceResult = { status: "ok"; next: DreamStep | null } | { status: "busy" } | { status: "not_found" } | { status: "finished" };

type Meter = { calls: number; tokens: number };
type StepFn = (ctx: Ctx, s: DreamStats, meter: Meter, locale: Locale) => Promise<StepStat>;

export async function advanceRun(ctx: Ctx, runId: string, locale: Locale): Promise<AdvanceResult> {
  const { data: run, error } = await ctx.db.from("dream_runs").select("id, status, stats, tokens_used").eq("id", runId).maybeSingle();
  if (error) throw new Error("could not load the dream run");
  if (!run) return { status: "not_found" };
  if (run.status !== "running") return { status: "finished" };
  const stats = parseStats(run.stats);
  const now = Date.now();
  if (stats.next >= DREAM_STEPS.length) {
    await ctx.db.from("dream_runs").update({ status: "done", finished_at: new Date(now).toISOString() }).eq("id", runId).eq("status", "running");
    return { status: "finished" };
  }
  if (!leaseFree(stats, now)) return { status: "busy" };

  const claimed: DreamStats = { ...stats, rev: stats.rev + 1, lease: { token: crypto.randomUUID(), until: new Date(now + LEASE_SECONDS * 1000).toISOString() } };
  const { data: hit, error: claimErr } = await ctx.db
    .from("dream_runs")
    .update({ stats: claimed as unknown as Json })
    .eq("id", runId)
    .eq("status", "running")
    .eq("stats->>rev", String(stats.rev))
    .select("id");
  if (claimErr) throw new Error("could not claim the dream run");
  if (!hit?.length) return { status: "busy" };

  const step = DREAM_STEPS[stats.next];
  const work: DreamStats = structuredClone(claimed);
  const meter: Meter = { calls: 0, tokens: 0 };
  let stat: StepStat;
  try {
    stat = await STEPS[step](ctx, work, meter, locale);
  } catch (e) {
    stat = failure(e, meter);
  }
  stat.calls = meter.calls;
  stat.tokens = meter.tokens;
  work.steps[step] = stat;
  work.calls += meter.calls;
  work.next = stats.next + 1;
  work.lease = null;
  work.rev = claimed.rev + 1;
  const finished = work.next >= DREAM_STEPS.length;
  const { data: saved, error: saveErr } = await ctx.db
    .from("dream_runs")
    .update({
      stats: work as unknown as Json,
      tokens_used: run.tokens_used + meter.tokens,
      ...(finished ? { status: "done", finished_at: new Date().toISOString() } : {}),
    })
    .eq("id", runId)
    .eq("stats->>rev", String(claimed.rev))
    .select("id");
  if (saveErr) throw new Error("could not save the dream step");
  // Lease expired and another runner took over: its state wins (proposals made here are deduped next time).
  if (!saved?.length) return { status: "busy" };
  return { status: "ok", next: finished ? null : DREAM_STEPS[work.next] };
}

// ── Model calls, gates and failures ──────────────────────────────────────────

function failure(e: unknown, meter: Meter): StepStat {
  const base = { calls: meter.calls, tokens: meter.tokens };
  if (e instanceof AiError) {
    if (e.reason === "unavailable") return { ...base, status: "skipped", reason: "ai_unavailable" };
    if (e.reason === "rate_limited") return { ...base, status: "skipped", reason: "rate_limited" };
    if (e.reason === "timeout") return { ...base, status: "failed", reason: "timeout" };
    if (e.reason === "invalid_output" || e.reason === "refused") return { ...base, status: "failed", reason: "invalid_output" };
    return { ...base, status: "failed", reason: "model" };
  }
  return { ...base, status: "failed", reason: "error" };
}

/** Why a model step cannot run now, or null when it may make `need` calls. */
function aiGate(ctx: Ctx, s: DreamStats, meter: Meter, step: DreamStep, need = 1): StepStat | null {
  if (!llmConfigured(ctx.user.id)) return { status: "skipped", reason: "ai_unavailable", calls: 0, tokens: 0 };
  if (meter.calls + need > STEP_CALLS[step] || s.calls + meter.calls + need > MAX_CALLS) return { status: "skipped", reason: "call_cap", calls: 0, tokens: 0 };
  return null;
}

async function callModel<S extends z.ZodType>(
  ctx: Ctx,
  meter: Meter,
  args: { model: string; system: string; prompt: string; schema: S; maxTokens: number; timeoutMs: number },
): Promise<z.infer<S>> {
  meter.calls += 1; // counted when attempted, so failed calls also spend the run's budget
  try {
    const res = await structured({ db: ctx.db, userId: ctx.user.id, kind: "dream", effort: "low", ...args });
    meter.tokens += res.tokensIn + res.tokensOut;
    return res.data;
  } catch (e) {
    if (e instanceof AiError && e.usage) meter.tokens += e.usage.tokensIn + e.usage.tokensOut;
    throw e;
  }
}

// ── Reads shared by the steps ────────────────────────────────────────────────

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Current knowledge (as of now), most recently recorded first, bounded. `forAi` (the default): the
 * rows may reach a model, so memories marked private are left out; the code-only gaps step
 * reads everything.
 */
async function currentRows(ctx: Ctx, forAi = true): Promise<KnowledgeAtRow[]> {
  const [{ data, error }, fence] = await Promise.all([ctx.db.rpc("knowledge_at", {}), forAi ? loadFence(ctx.db) : null]);
  if (error) throw new Error("could not read current knowledge");
  const rows = fence ? (data ?? []).filter((r) => aiAllowed(fence, { memoryId: r.memory_id, versionId: r.version_id })) : (data ?? []);
  return [...rows].sort((a, b) => b.sys_from.localeCompare(a.sys_from)).slice(0, LIMITS.memories);
}

async function currentLinks(ctx: Ctx): Promise<LinkLite[]> {
  const { data, error } = await ctx.db.rpc("links_at", {});
  if (error) throw new Error("could not read current links");
  return (data ?? []).map((l) => ({ from: l.from_memory_id, to: l.to_memory_id, relation: l.relation_type }));
}

/** Pairs earlier Dream runs already proposed, and memories awaiting a proposed merge. */
async function priorProposals(ctx: Ctx): Promise<{ blocked: Set<string>; busy: Set<string> }> {
  const { data, error } = await ctx.db
    .from("proposals")
    .select("type, origin, status, payload")
    .in("origin", ["dream", "serendipity"])
    .in("type", ["merge", "link"])
    .order("created_at", { ascending: false })
    .limit(LIMITS.priorProposals);
  if (error) throw new Error("could not read earlier proposals");
  return { blocked: blockedPairs(data ?? []), busy: pendingMergeMembers(data ?? []) };
}

const promptMemory = (r: KnowledgeAtRow): PromptMemory => ({ memoryId: r.memory_id, versionId: r.version_id, kind: r.kind, title: r.title, content: r.content });

/** Items to compare: current versions with their vectors (stored, else computed in memory only) and sources. */
async function dreamItems(ctx: Ctx, rows: KnowledgeAtRow[]): Promise<DreamItem[]> {
  const ids = rows.map((r) => r.version_id);
  const vectors = new Map<string, number[]>();
  const sources = new Map<string, Set<string>>();
  for (const r of rows) if (r.source_id) sources.set(r.version_id, new Set([r.source_id]));
  for (const part of chunks(ids, 100)) {
    const [{ data: vers, error: vErr }, { data: ev, error: eErr }] = await Promise.all([
      ctx.db.from("memory_versions").select("id, embedding").in("id", part).not("embedding", "is", null),
      ctx.db.from("evidence").select("subject_version_id, cited_chunk_id").in("subject_version_id", part).not("cited_chunk_id", "is", null).is("sys_to", null),
    ]);
    if (vErr || eErr) throw new Error("could not read vectors or evidence");
    for (const v of vers ?? []) {
      const vec = parseVector(v.embedding);
      if (vec) vectors.set(v.id, vec);
    }
    const chunkIds = [...new Set((ev ?? []).map((e) => e.cited_chunk_id).filter((c): c is string => Boolean(c)))];
    if (chunkIds.length) {
      const { data: ch } = await ctx.db.from("source_chunks").select("id, source_id").in("id", chunkIds);
      const sourceOf = new Map((ch ?? []).map((c) => [c.id, c.source_id]));
      for (const e of ev ?? []) {
        const s = e.cited_chunk_id ? sourceOf.get(e.cited_chunk_id) : undefined;
        if (s && e.subject_version_id) sources.set(e.subject_version_id, (sources.get(e.subject_version_id) ?? new Set()).add(s));
      }
    }
  }
  // Versions without a stored vector (e.g. seeded data) are embedded for this run only: nothing is
  // written back (a run never writes memory_versions). Failure leaves the lexical fallback.
  const missing = rows.filter((r) => !vectors.has(r.version_id));
  if (missing.length && embeddingsConfigured(ctx.user.id)) {
    try {
      for (const part of chunks(missing, 100)) {
        const vs = await embed(ctx.db, ctx.user.id, part.map((r) => `${r.title}\n${r.content}`.slice(0, 4000)));
        part.forEach((r, i) => vectors.set(r.version_id, vs[i]));
      }
    } catch {
      // lexical fallback for the rest
    }
  }
  return rows.map((r) => ({
    memoryId: r.memory_id,
    versionId: r.version_id,
    kind: r.kind,
    title: r.title,
    text: `${r.title}\n${r.content}`,
    vector: vectors.get(r.version_id) ?? null,
    sourceIds: [...(sources.get(r.version_id) ?? [])],
  }));
}

// ── Proposals (one review batch per run) ──────────────────────────────

type NewProposal = { type: "merge" | "link"; origin: "dream" | "serendipity"; payload: Record<string, unknown>; sourceId: string | null; cites: string[] };

/**
 * Inserts proposals into the run's single review batch (created on first use) with evidence rows
 * citing the current versions they are about: provenance for the reviewer, and the hook by which
 * deleting either memory redacts the proposal (migration 0600). If the evidence cannot be stored,
 * the new proposals are rejected (clients cannot delete proposals) and the step fails.
 */
async function propose(ctx: Ctx, s: DreamStats, list: NewProposal[]): Promise<string[]> {
  if (!list.length) return [];
  if (!s.batch_id) {
    const { data, error } = await ctx.db.from("review_batches").insert({ user_id: ctx.user.id, origin: "dream" }).select("id").single();
    if (error || !data) throw new Error("could not create the review batch");
    s.batch_id = data.id;
  }
  const ids: string[] = [];
  for (const p of list) {
    const { data, error } = await ctx.db
      .from("proposals")
      .insert({ user_id: ctx.user.id, batch_id: s.batch_id, type: p.type, payload: p.payload as Json, origin: p.origin, source_id: p.sourceId })
      .select("id")
      .single();
    if (error || !data) break;
    ids.push(data.id);
  }
  const rows = ids.flatMap((id, i) =>
    list[i].cites.map((v) => ({ user_id: ctx.user.id, subject_proposal_id: id, cited_version_id: v, quote: null, stance: "supports" as const })),
  );
  const { error } = rows.length ? await ctx.db.from("evidence").insert(rows) : { error: null };
  if (error || ids.length < list.length) {
    if (ids.length) await ctx.db.rpc("reject_batch", { p_batch_id: s.batch_id, p_only: ids });
    throw new Error("could not store the proposals");
  }
  return ids;
}

/**
 * Stats of the latest earlier runs (ids and counts only), newest first. Runs that found no changes
 * judged nothing, so they are fetched but not counted against the lookback of runs that did.
 */
async function priorRuns(ctx: Ctx): Promise<{ all: DreamStats[]; judging: DreamStats[] }> {
  const { data, error } = await ctx.db.from("dream_runs").select("stats").order("created_at", { ascending: false }).limit(JUDGED_LOOKBACK_RUNS * 3);
  if (error) throw new Error("could not read earlier dream runs");
  const all = (data ?? []).map((r) => parseStats(r.stats));
  return { all, judging: all.filter((r) => !r.no_changes).slice(0, JUDGED_LOOKBACK_RUNS) };
}

/** What Dream reads, as one hash: a new version, link, language or AI setting gives a new value. */
function knowledgeFingerprint(rows: KnowledgeAtRow[], links: LinkLite[], locale: Locale, userId: string): string {
  const h = createHash("sha256").update(`${locale}|${llmConfigured(userId)}|${embeddingsConfigured(userId)}\n`);
  for (const id of rows.map((r) => r.version_id).sort()) h.update(`${id}\n`);
  for (const l of links.map((x) => `${x.from}>${x.to}:${x.relation}`).sort()) h.update(`${l}\n`);
  return h.digest("hex");
}

const NO_CHANGES: StepStat = { status: "done", reason: "no_changes", calls: 0, tokens: 0 };

// ── Step 1 · duplicates (and the candidate plan for step 2) ──────────────────

const stepDuplicates: StepFn = async (ctx, s, meter, locale) => {
  const [rows, links, { blocked, busy }, runs] = await Promise.all([currentRows(ctx), currentLinks(ctx), priorProposals(ctx), priorRuns(ctx)]);
  // Run-level change gate: same knowledge as an earlier run that left no model work → no AI step calls.
  const fingerprint = knowledgeFingerprint(rows, links, locale, ctx.user.id);
  const last = runs.all.find((r) => r.fingerprint && r.next >= DREAM_STEPS.length);
  if (last && exhaustedRun(last, fingerprint)) {
    s.fingerprint = fingerprint;
    s.no_changes = true;
    return { ...NO_CHANGES, candidates: 0 };
  }
  const prior = runs.judging;
  const items = await dreamItems(ctx, rows);
  // A version left without a vector (embedding failed) may hide candidates: no fingerprint, so the
  // next run computes again instead of trusting this one as exhaustive.
  if (items.every((i) => i.vector) || !embeddingsConfigured(ctx.user.id)) s.fingerprint = fingerprint;
  const version = new Map(rows.map((r) => [r.memory_id, r.version_id]));
  // Pairs judged earlier with the same versions are not sent again.
  const blockedMerge = new Set([...blocked, ...judgedPairs(prior, "duplicates", "merge", version)]);
  const blockedLink = new Set([...blocked, ...judgedPairs(prior, "relationships", "link", version)]);
  const dups = duplicateCandidates(items.filter((i) => !busy.has(i.memoryId)), blockedMerge);
  const inMerge = new Set([...busy, ...dups.flatMap((p) => [p.a, p.b])]);
  s.plan = {
    bridges: bridgeCandidates(items, links, blockedLink, inMerge).map((p) => [p.a, p.b]),
    cocited: coCitedPairs(items, links, blockedLink, inMerge).map((p) => [p.a, p.b, p.sourceId]),
  };
  const stat: StepStat = { status: "done", calls: 0, tokens: 0, candidates: dups.length, proposed: 0 };
  if (!dups.length) return stat;
  const gate = aiGate(ctx, s, meter, "duplicates");
  if (gate) return { ...gate, candidates: dups.length };

  const byMemory = new Map(rows.map((r) => [r.memory_id, r]));
  const out = await callModel(ctx, meter, {
    model: MODELS.fast,
    system: duplicatesSystem(locale),
    prompt: duplicatesPrompt(dups.map((p) => ({ a: promptMemory(byMemory.get(p.a)!), b: promptMemory(byMemory.get(p.b)!) })), newNonce()),
    schema: duplicateSchema,
    maxTokens: 1200,
    timeoutMs: 30_000,
  });
  const merges = selectMerges(out, dups);
  stat.judged = dups.map((p) => versionPairKey(version.get(p.a)!, version.get(p.b)!));
  const ids = await propose(
    ctx,
    s,
    merges.map((m) => ({
      type: "merge", origin: "dream", payload: mergePayload(m), sourceId: null,
      cites: [byMemory.get(m.keep)!.version_id, byMemory.get(m.merge)!.version_id],
    })),
  );
  return { ...stat, proposed: ids.length, proposal_ids: ids };
};

// ── Step 2 · potential relationships (Serendipity + co-cited) ────────────────

const stepRelationships: StepFn = async (ctx, s, meter, locale) => {
  if (s.no_changes) return NO_CHANGES;
  const planned: (Pair | CoCitedPair)[] = [
    ...s.plan.bridges.map(([a, b]) => ({ a, b, score: 0 })),
    ...s.plan.cocited.map(([a, b, sourceId]) => ({ a, b, score: 0, sourceId })),
  ];
  const stat: StepStat = { status: "done", calls: 0, tokens: 0, candidates: planned.length, proposed: 0 };
  if (!planned.length) return stat;
  const gate = aiGate(ctx, s, meter, "relationships");
  if (gate) return { ...gate, candidates: planned.length };

  // Re-read: a memory merged or deleted since step 1 drops its pairs.
  const byMemory = new Map((await currentRows(ctx)).map((r) => [r.memory_id, r]));
  const pairs = planned.filter((p) => byMemory.has(p.a) && byMemory.has(p.b));
  if (!pairs.length) return { ...stat, candidates: 0 };
  const promptPairs: BridgePromptPair[] = pairs.map((p) => ({
    a: promptMemory(byMemory.get(p.a)!),
    b: promptMemory(byMemory.get(p.b)!),
    label: "sourceId" in p ? "same source" : "unexpected",
  }));
  const out = await callModel(ctx, meter, {
    model: MODELS.fast,
    system: bridgesSystem(locale),
    prompt: bridgesPrompt(promptPairs, newNonce()),
    schema: bridgeSchema,
    maxTokens: 1500,
    timeoutMs: 30_000,
  });
  const links = selectBridges(out, pairs);
  stat.judged = pairs.map((p) => versionPairKey(byMemory.get(p.a)!.version_id, byMemory.get(p.b)!.version_id));
  const ids = await propose(
    ctx,
    s,
    links.map((l) => ({
      type: "link", origin: l.origin, payload: linkPayload(l), sourceId: l.sourceId,
      cites: [byMemory.get(l.from)!.version_id, byMemory.get(l.to)!.version_id],
    })),
  );
  return { ...stat, candidates: pairs.length, proposed: ids.length, proposal_ids: ids };
};

// ── Step 3 · conflicts (deep path over recent versions not yet checked) ──────

const stepConflicts: StepFn = async (ctx, s, meter) => {
  if (s.no_changes) return NO_CHANGES;
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
  const [{ data: recent, error }, runs, fence] = await Promise.all([
    ctx.db
      .from("memory_versions")
      .select("id, memory_id, title, content, valid_from, valid_to, embedding")
      .is("sys_to", null)
      .eq("retracted", false)
      .is("redacted_at", null)
      .in("change_type", ["create", "update", "correct"])
      .gte("sys_from", since)
      .order("sys_from", { ascending: false })
      .limit(40),
    priorRuns(ctx),
    loadFence(ctx.db),
  ]);
  if (error) throw new Error("could not read recent versions");
  const checkedBefore = new Set(runs.judging.flatMap((r) => r.steps.conflicts?.ids ?? []));
  const todo = (recent ?? [])
    .filter((v) => v.title && v.content && !checkedBefore.has(v.id) && aiAllowed(fence, { memoryId: v.memory_id, versionId: v.id }))
    .slice(0, LIMITS.conflictVersions);
  if (!todo.length) return { status: "done", reason: "nothing_to_check", calls: 0, tokens: 0, ids: [], conflict_ids: [] };
  const gate = aiGate(ctx, s, meter, "conflicts");
  if (gate) return gate; // not recorded as checked: the next run looks at them again

  const ids = todo.map((v) => v.id);
  const { data: known } = await ctx.db
    .from("conflicts")
    .select("version_a, version_b")
    .or(`version_a.in.(${ids.join(",")}),version_b.in.(${ids.join(",")})`);
  const checked: string[] = [];
  const flagged: string[] = [];
  for (const v of todo) {
    if (aiGate(ctx, s, meter, "conflicts")) break; // per-step and per-run call caps
    const exclude = new Set((known ?? []).flatMap((c) => (c.version_a === v.id ? [c.version_b] : c.version_b === v.id ? [c.version_a] : [])));
    try {
      const r = await judgeConflicts(
        ctx,
        { memoryId: v.memory_id, versionId: v.id, title: v.title!, content: v.content!, validFrom: v.valid_from, validTo: v.valid_to },
        { detectedBy: "dream", kind: "dream", embedding: typeof v.embedding === "string" ? v.embedding : undefined, exclude },
      );
      if (r.called) meter.calls += 1;
      meter.tokens += r.tokens;
      // flag_conflict returns the existing row when a pair is met again from its other side: keep ids unique.
      for (const id of r.flagged) if (!flagged.includes(id)) flagged.push(id);
      checked.push(v.id);
    } catch (e) {
      if (e instanceof AiError) {
        meter.calls += 1;
        if (e.usage) meter.tokens += e.usage.tokensIn + e.usage.tokensOut;
      }
      return { ...failure(e, meter), ids: checked, conflict_ids: flagged };
    }
  }
  return { status: "done", calls: 0, tokens: 0, ids: checked, conflict_ids: flagged };
};

// ── Step 4 · unresolved decisions (no model) ─────────────────────────────────

const stepDecisions: StepFn = async (ctx) => {
  const { data: decisions, error } = await ctx.db.from("memories").select("id").eq("kind", "decision").eq("status", "active").limit(200);
  if (error) throw new Error("could not read decisions");
  const ids = (decisions ?? []).map((d) => d.id);
  if (!ids.length) return { status: "done", calls: 0, tokens: 0, ids: [] };
  const { data: versions, error: vErr } = await ctx.db
    .from("memory_versions")
    .select("memory_id, sys_from, valid_from")
    .in("memory_id", ids)
    .is("sys_to", null)
    .eq("retracted", false)
    .limit(400);
  if (vErr) throw new Error("could not read decision versions");
  return { status: "done", calls: 0, tokens: 0, ids: staleDecisions(versions ?? [], Date.now(), STALE_DAYS).map((v) => v.memory_id) };
};

// ── Step 5 · knowledge gaps (no model) ───────────────────────────────────────

const stepGaps: StepFn = async (ctx) => {
  const [rows, links] = await Promise.all([currentRows(ctx, false), currentLinks(ctx)]);
  return { status: "done", calls: 0, tokens: 0, gaps: knowledgeGaps(rows.map((r) => ({ memoryId: r.memory_id, kind: r.kind })), links) };
};

// ── Step 6 · discoveries digest (Evidence format, layer 1 checked) ───────────

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : null);

const stepDiscoveries: StepFn = async (ctx, s, meter, locale) => {
  if (s.no_changes) {
    // Point at the digest of the run whose knowledge this is (no call); stale decisions and gaps,
    // which can change with time alone, are shown by their own steps of this run.
    const d = (await priorRuns(ctx)).all.find((r) => r.fingerprint === s.fingerprint && r.steps.discoveries?.message_id)?.steps.discoveries;
    return d ? { ...NO_CHANGES, message_id: d.message_id, claims: d.claims ?? 0, downgraded: d.downgraded ?? 0, digest_key: d.digest_key } : NO_CHANGES;
  }
  const st = s.steps;
  const proposalIds = [...(st.duplicates?.proposal_ids ?? []), ...(st.relationships?.proposal_ids ?? [])];
  const conflictIds = st.conflicts?.conflict_ids ?? [];
  const staleIds = st.decisions?.ids ?? [];
  const gaps = st.gaps?.gaps ?? { goals: [], projects: [], people: [] };
  const any = proposalIds.length + conflictIds.length + staleIds.length + gaps.goals.length + gaps.projects.length + gaps.people.length;
  if (!any) return { status: "done", reason: "nothing_to_check", calls: 0, tokens: 0, claims: 0 };
  const gate = aiGate(ctx, s, meter, "discoveries");
  if (gate) return gate;

  const [rows, { data: props }, { data: conflicts }] = await Promise.all([
    currentRows(ctx),
    proposalIds.length ? ctx.db.from("proposals").select("id, type, origin, payload, redacted_at").in("id", proposalIds) : Promise.resolve({ data: [] }),
    conflictIds.length ? ctx.db.from("conflicts").select("id, version_a, version_b, relation, kind, explanation").in("id", conflictIds) : Promise.resolve({ data: [] }),
  ]);
  const byMemory = new Map(rows.map((r) => [r.memory_id, r]));
  const used = new Map<string, PromptMemory>();
  const ref = (memoryId: string | null) => {
    const r = memoryId ? byMemory.get(memoryId) : undefined;
    if (!r) return null;
    if (!used.has(r.version_id) && used.size < LIMITS.digestItems) used.set(r.version_id, promptMemory(r));
    return used.has(r.version_id) ? `version:${r.version_id}` : null;
  };
  const lines: string[] = [];
  const computed: string[] = []; // found by code, not by a model: the support check may rely on them
  for (const p of props ?? []) {
    if (p.redacted_at) continue;
    const pl = obj(p.payload);
    if (p.type === "merge") {
      const a = ref(str(pl.keep_memory_id));
      const b = ref(str(pl.merge_memory_id));
      if (a && b) lines.push(`Proposed merge (awaiting the user's approval): ${b} into ${a}. Reason given: ${str(pl.reason) ?? ""}`);
    } else {
      const a = ref(str(pl.from_memory_id));
      const b = ref(str(pl.to_memory_id));
      if (a && b) lines.push(`Proposed ${p.origin === "serendipity" ? "unexpected " : ""}link (awaiting approval): ${a} ${str(pl.relation_type)} ${b}. Reason given: ${str(pl.reason) ?? ""}`);
    }
  }
  const conflictVersions = (conflicts ?? []).flatMap((c) => [c.version_a, c.version_b]);
  if (conflictVersions.length) {
    const { data: cv } = await ctx.db.from("memory_versions").select("id, memory_id, title, content").in("id", conflictVersions).is("redacted_at", null);
    const kindOf = new Map(rows.map((r) => [r.memory_id, r.kind]));
    const fence = await loadFence(ctx.db);
    for (const v of cv ?? []) {
      if (v.title && v.content && !used.has(v.id) && used.size < LIMITS.digestItems && aiAllowed(fence, { memoryId: v.memory_id, versionId: v.id })) {
        used.set(v.id, { memoryId: v.memory_id, versionId: v.id, kind: kindOf.get(v.memory_id) ?? "memory", title: v.title, content: v.content });
      }
    }
    for (const c of conflicts ?? []) {
      if (!used.has(c.version_a) || !used.has(c.version_b)) continue;
      // Only a logical contradiction is stated as one; practical kinds are possible conflicts.
      const what = c.relation !== "contradicts" || !c.kind ? `Flagged conflict (${c.relation})`
        : c.kind === "logical" ? "Flagged logical contradiction"
        : `Possible ${c.kind === "goal_tension" ? "tension with a goal" : `${c.kind} conflict`} (an alert for the user to review, not a confirmed contradiction)`;
      lines.push(`${what} between version:${c.version_a} and version:${c.version_b}: ${c.explanation ?? ""}`);
    }
  }
  for (const id of staleIds) {
    const a = ref(id);
    if (a) computed.push(`Decision not revisited for over ${STALE_DAYS} days: ${a}`);
  }
  for (const id of gaps.goals) {
    const a = ref(id);
    if (a) computed.push(`Goal with no project linked as advancing it: ${a}`);
  }
  for (const id of gaps.projects) {
    const a = ref(id);
    if (a) computed.push(`Project not linked to any decision: ${a}`);
  }
  for (const id of gaps.people) {
    const a = ref(id);
    if (a) computed.push(`Person with no links to anything else: ${a}`);
  }
  lines.push(...computed);
  if (!lines.length || !used.size) return { status: "done", reason: "nothing_to_check", calls: 0, tokens: 0, claims: 0 };

  // Same findings over the same versions, written under the same rules: reuse that digest, no call.
  const digestKey = createHash("sha256").update(`${PROMPT_VERSION}\n${digestInput(lines)}`).digest("hex");
  const reuse = reusableDigest((await priorRuns(ctx)).all, digestKey);
  const alive = reuse?.message_id
    ? (await ctx.db.from("messages").select("id").eq("id", reuse.message_id).is("redacted_at", null).maybeSingle()).data
    : null;
  if (reuse && alive) {
    return { status: "done", reason: "unchanged", calls: 0, tokens: 0, claims: reuse.claims ?? 0, downgraded: reuse.downgraded ?? 0, message_id: reuse.message_id, digest_key: digestKey };
  }

  const memories = [...used.values()];
  const out = await callModel(ctx, meter, {
    model: MODELS.reasoning,
    system: digestSystem(locale),
    prompt: digestPrompt(lines, memories, newNonce()),
    schema: digestSchema,
    maxTokens: 1500,
    timeoutMs: 90_000,
  });

  // Layer 1 against exactly the memories the model was given, then layer 2: one small
  // call that can only downgrade or remove. When it cannot run, claims stay "not checked".
  const allowed = new Set(memories.map((m) => `version:${m.versionId}`));
  const records = new Map([...(await loadCitedRecords(ctx.db, out.claims))].filter(([k]) => allowed.has(k)));
  let checked: CheckedClaim[] = validateClaims(out.claims, records).map((c) => (c.kind === "missing" ? c : { ...c, support: "unchecked" as const }));
  if (!aiGate(ctx, s, meter, "discoveries")) {
    meter.calls += 1;
    try {
      checked = await supportCheck(ctx, checked, newNonce(), { rule: DIGEST_SUPPORT_RULE, given: [digestDates(memories), ...computed], onTokens: (n) => (meter.tokens += n) });
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      if (e.usage) meter.tokens += e.usage.tokensIn + e.usage.tokensOut;
    }
  }
  checked = groundDigest(checked);
  const messageId = await persistDigest(ctx, checked, memories.map((m) => m.versionId));
  return {
    status: "done", calls: 0, tokens: 0, claims: checked.length, downgraded: checked.filter((c) => c.downgraded).length, message_id: messageId,
    digest_key: digestKey,
  };
};

/**
 * The digest is derived text, so it is not stored in dream_runs.stats (ids/counts only). It is
 * stored like an Assistant answer: one conversation + one assistant message whose
 * `retrieval` lists every version the model saw and whose valid citations get evidence rows, so
 * deleting or redacting any of those memories redacts the digest (migration 0600).
 */
async function persistDigest(ctx: Ctx, claims: CheckedClaim[], versionIds: string[]): Promise<string> {
  const { data: conv, error } = await ctx.db
    .from("conversations")
    .insert({ user_id: ctx.user.id, title: `Dream ${new Date().toISOString().slice(0, 10)}` })
    .select("id")
    .single();
  if (error || !conv) throw new Error("could not store the digest");
  const { data: msg, error: mErr } = await ctx.db
    .from("messages")
    .insert({
      user_id: ctx.user.id, conversation_id: conv.id, role: "assistant",
      content: claims.map((c) => c.text).join("\n").slice(0, 40_000) || "—",
      claims: claims as unknown as Json,
      retrieval: versionIds.map((id) => ({ type: "version", id })),
    })
    .select("id")
    .single();
  if (mErr || !msg) throw new Error("could not store the digest");
  const rows = claims.flatMap((c) =>
    c.citations.filter((x) => x.ok && x.type === "version").map((x) => ({
      user_id: ctx.user.id, subject_message_id: msg.id, cited_version_id: x.id, quote: x.quote ?? null, stance: "supports" as const,
    })),
  );
  if (rows.length) await ctx.db.from("evidence").insert(rows);
  return msg.id;
}

const STEPS: Record<DreamStep, StepFn> = {
  duplicates: stepDuplicates,
  relationships: stepRelationships,
  conflicts: stepConflicts,
  decisions: stepDecisions,
  gaps: stepGaps,
  discoveries: stepDiscoveries,
};
