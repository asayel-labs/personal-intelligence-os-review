import "server-only";
import { chunkText } from "@/lib/ingest/chunk";
import { normalizeText } from "@/lib/ingest/file";
import { intakeText } from "@/lib/ingest/service";
import { getBatch, type BatchView } from "@/lib/ingest/queries";
import { loadEvolution } from "@/lib/evolution/service";
import { toMemoryError } from "@/lib/memory/errors";
import type { Ctx } from "@/lib/memory/service";
import type { GapDecisionRow, Json } from "@/lib/supabase/types";
import { buildAnswer, type Answer, type AnswerError, type Draft, type Words } from "./answer";
import { findGaps } from "./engine";
import { shapeAnswer } from "./shape";
import type { Demand, Gap, GapDecision, GapInput, GapStatus, GapType } from "./types";

/**
 * lib/gaps — «ما لم أعرفه بعد». Reads the owner's own rows under RLS; questions are
 * computed on every read and never stored. Writes only on the owner's action: a decision about a
 * question, or an answer that becomes a review batch (nothing changes knowledge before approval).
 */
const DEMAND_DAYS = 120; // a question from last year is not a present need

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
type ClaimLite = { kind?: unknown; text?: unknown; citations?: unknown };
const claimsOf = (v: unknown): ClaimLite[] => (Array.isArray(v) ? (v as ClaimLite[]) : []);
const citedVersions = (c: ClaimLite) => (Array.isArray(c.citations) ? (c.citations as { type?: string; id?: string }[]) : []).filter((x) => x.type === "version" && x.id).map((x) => x.id!);

/** What the assistant and the council needed and did not find, from their stored answers. */
async function loadDemands(ctx: Ctx, memoryOf: Map<string, string>): Promise<Demand[]> {
  const since = new Date(Date.now() - DEMAND_DAYS * 86_400_000).toISOString();
  const [answers, sessions] = await Promise.all([
    ctx.db.from("messages").select("id, conversation_id, claims, created_at").eq("role", "assistant").is("redacted_at", null)
      .contains("claims", JSON.stringify([{ kind: "missing" }])).gte("created_at", since).order("created_at", { ascending: false }).limit(40),
    ctx.db.from("council_sessions").select("id, decision_memory_id").in("status", ["decided", "awaiting_decision"]).gte("created_at", since)
      .order("created_at", { ascending: false }).limit(10),
  ]);
  if (answers.error || sessions.error) throw toMemoryError(answers.error ?? sessions.error);
  const out: Demand[] = [];
  const toMemories = (ids: string[]) => [...new Set(ids.map((v) => memoryOf.get(v)).filter((m): m is string => Boolean(m)))];

  const convs = [...new Set((answers.data ?? []).map((a) => a.conversation_id))];
  if (convs.length) {
    const [present, asked] = await Promise.all([
      // A question about the past ("as of July") is not something missing today.
      ctx.db.from("conversations").select("id").in("id", convs).is("as_of_sys", null).is("as_of_valid", null),
      ctx.db.from("messages").select("conversation_id, content, created_at").in("conversation_id", convs).eq("role", "user").is("redacted_at", null).order("created_at", { ascending: false }).limit(400),
    ]);
    if (present.error || asked.error) throw toMemoryError(present.error ?? asked.error);
    const now = new Set((present.data ?? []).map((c) => c.id));
    for (const a of answers.data ?? []) {
      if (!now.has(a.conversation_id)) continue;
      const claims = claimsOf(a.claims);
      const missing = claims.filter((c) => c.kind === "missing" && typeof c.text === "string");
      const question = (asked.data ?? []).find((m) => m.conversation_id === a.conversation_id && Date.parse(m.created_at) <= Date.parse(a.created_at))?.content?.trim();
      const cites = toMemories(claims.flatMap(citedVersions));
      // Nothing was found at all: the owner's own question says it best. Otherwise, the part that was missing.
      const text = missing.length === claims.length && question && question.length <= 300 ? question : String(missing[0].text);
      out.push({ id: a.id, source: "assistant", at: a.created_at, text, cites });
    }
  }
  const ids = (sessions.data ?? []).map((s) => s.id);
  if (ids.length) {
    const { data: turns, error } = await ctx.db.from("council_turns").select("session_id, content, created_at").in("session_id", ids).eq("step", 5).order("created_at", { ascending: false });
    if (error) throw toMemoryError(error);
    const seen = new Set<string>();
    for (const t of turns ?? []) {
      const content = obj(t.content);
      const claims = claimsOf(obj(content.output).claims ?? content.claims);
      if (!claims.length || seen.has(t.session_id)) continue; // a resumed step keeps its failed turn: the good one counts
      seen.add(t.session_id);
      const decision = sessions.data!.find((s) => s.id === t.session_id)?.decision_memory_id;
      claims.filter((c) => c.kind === "missing" && typeof c.text === "string").slice(0, 2).forEach((c, i) =>
        out.push({ id: `${t.session_id}/${i}`, source: "council", at: t.created_at, text: String(c.text), cites: decision ? [decision] : toMemories(claims.flatMap(citedVersions)) }));
    }
  }
  return out;
}

const toDecision = (d: GapDecisionRow): GapDecision => ({
  id: d.id, fingerprint: d.fingerprint, type: d.gap_type as GapType, memoryId: d.memory_id, versionId: d.version_id, status: d.status,
  question: d.question, snoozeUntil: d.snooze_until, snoozeCount: d.snooze_count, decidedAt: d.decided_at,
});

export type Loaded = { input: GapInput; rows: GapDecisionRow[]; gaps: Gap[] };

export async function loadGaps(ctx: Ctx): Promise<Loaded> {
  const [evo, decided] = await Promise.all([
    loadEvolution(ctx),
    ctx.db.from("gap_decisions").select("*").order("decided_at", { ascending: false }).limit(1000),
  ]);
  if (decided.error) throw toMemoryError(decided.error);
  const demands = await loadDemands(ctx, new Map(evo.versions.map((v) => [v.id, v.memoryId])));
  const rows = (decided.data ?? []) as GapDecisionRow[];
  const input: GapInput = { ...evo, demands, decisions: rows.map(toDecision) };
  return { input, rows, gaps: findGaps(input) };
}

/** Answers waiting for approval (newest first), and the answers whose every proposal was rejected: those questions can be asked again. */
export async function answerStates(ctx: Ctx, rows: GapDecisionRow[]): Promise<{ pending: { question: string | null; batch: BatchView }[]; rejected: Set<string> }> {
  const withBatch = rows.filter((r) => r.batch_id).slice(0, 100);
  if (!withBatch.length) return { pending: [], rejected: new Set() };
  const { data, error } = await ctx.db.from("proposals").select("batch_id, status, redacted_at").in("batch_id", withBatch.map((r) => r.batch_id!));
  if (error) throw toMemoryError(error);
  const open = new Set((data ?? []).filter((p) => p.status === "pending" && p.redacted_at === null).map((p) => p.batch_id));
  const kept = new Set((data ?? []).filter((p) => p.status !== "rejected").map((p) => p.batch_id));
  const rejected = new Set(withBatch.filter((r) => !kept.has(r.batch_id)).map((r) => r.id));
  const views = await Promise.all(withBatch.filter((r) => open.has(r.batch_id)).slice(0, 20).map(async (r) => ({ question: r.question, batch: await getBatch(ctx, r.batch_id!) })));
  return { pending: views.filter((v): v is { question: string | null; batch: BatchView } => v.batch !== null), rejected };
}

function rowFor(ctx: Ctx, g: Gap, question: string, status: GapStatus, snoozeUntil: string | null) {
  const [ref] = g.demand ? g.demand.id.split("/") : [null];
  return {
    user_id: ctx.user.id, fingerprint: g.fingerprint, gap_type: g.type, memory_id: g.item?.memoryId ?? null, version_id: g.item?.versionId ?? null,
    message_id: g.demand?.source === "assistant" ? ref : null, session_id: g.demand?.source === "council" ? ref : null,
    status, question: (g.demand?.text ?? question).slice(0, 1000), basis: g.basis.map((b) => ({ id: b.versionId })) as Json, snooze_until: snoozeUntil,
  };
}

/**
 * Records a decision. One row per question; a question that came back after a delay updates its row.
 * Null when another request already answered it (a double submit writes nothing twice).
 */
async function decide(ctx: Ctx, g: Gap, question: string, status: GapStatus, snoozeUntil: string | null = null): Promise<string | null> {
  const row = rowFor(ctx, g, question, status, snoozeUntil);
  const ins = await ctx.db.from("gap_decisions").insert(row).select("id").single();
  if (!ins.error) return ins.data.id;
  if (ins.error.code !== "23505") throw toMemoryError(ins.error);
  const old = await ctx.db.from("gap_decisions").select("id, status, version_id, batch_id").eq("fingerprint", g.fingerprint).single();
  if (old.error) throw toMemoryError(old.error);
  const answered = old.data.status === "answered" || old.data.status === "premise_rejected";
  if (answered && old.data.version_id === row.version_id) return null;
  let q = ctx.db.from("gap_decisions")
    .update({ status, version_id: row.version_id, question: row.question, basis: row.basis, snooze_until: snoozeUntil, source_id: null, batch_id: null })
    .eq("id", old.data.id).eq("status", old.data.status);
  q = old.data.batch_id ? q.eq("batch_id", old.data.batch_id) : q.is("batch_id", null); // the row as it was read: a second writer finds nothing
  const { data, error } = await q.select("id");
  if (error) throw toMemoryError(error);
  return data?.[0]?.id ?? null;
}

export type Outcome = { ok: true } | { ok: false; error: AnswerError | "gone" | "failed" };

export async function setAside(ctx: Ctx, fingerprint: string, status: "snoozed" | "dismissed" | "not_important", questionOf: (g: Gap) => string, snoozeUntil: string | null): Promise<Outcome> {
  const { gaps } = await loadGaps(ctx);
  const g = gaps.find((x) => x.fingerprint === fingerprint);
  if (!g) return { ok: false, error: "gone" };
  await decide(ctx, g, questionOf(g), status, snoozeUntil);
  return { ok: true };
}

/** Undo: the question may be asked again. Knowledge is not involved, so nothing else changes. */
export async function askAgain(ctx: Ctx, id: string): Promise<void> {
  const { data, error } = await ctx.db.from("gap_decisions").select("*").eq("id", id).maybeSingle();
  if (error) throw toMemoryError(error);
  if (!data) return;
  const row = data as GapDecisionRow;
  const answer = row.status === "answered" || row.status === "premise_rejected";
  if (answer && !(await answerStates(ctx, [row])).rejected.has(id)) return; // an answer that waits or was approved stands
  const del = await ctx.db.from("gap_decisions").delete().eq("id", id);
  if (del.error) throw toMemoryError(del.error);
}

/**
 * An answer: claim the question → keep the owner's words as a source → proposals with that source as
 * evidence. The claim comes first so a double submit stops there; a failure later releases it.
 */
export async function submitAnswer(ctx: Ctx, fingerprint: string, answer: Answer, questionOf: (g: Gap) => string, answerLine: (g: Gap) => string, words: Words): Promise<Outcome> {
  const { gaps, input } = await loadGaps(ctx);
  const g = gaps.find((x) => x.fingerprint === fingerprint);
  if (!g) return { ok: false, error: "gone" };
  if (answer.mode === "target" && !input.memories.has(answer.target)) return { ok: false, error: "not_offered" };
  const isPrivate = [g.item, g.other].some((i) => i && input.memories.get(i.memoryId)?.aiAccess !== "allowed");
  const built = buildAnswer(g, answer, words, input.now, { isPrivate });
  if (!built.ok) return built;
  const question = questionOf(g);
  const id = await decide(ctx, g, question, answer.mode === "premise" ? "premise_rejected" : "answered");
  if (!id) return { ok: false, error: "gone" };
  try {
    let drafts = built.drafts;
    if (answer.mode === "text" && g.item && !isPrivate) drafts = [await shapeAnswer(ctx, drafts[0], g.item, question, answer.text), ...drafts.slice(1)];
    // The words of an answer about a private item stay on the item: a source would be a second, open copy.
    const sourceId = isPrivate ? null : await keepWords(ctx, question, answerLine(g));
    const batchId = await propose(ctx, drafts, question, sourceId, normalizeText(answerLine(g)));
    const { data, error } = await ctx.db.from("gap_decisions").update({ batch_id: batchId, source_id: sourceId }).eq("id", id).select("id");
    if (error || !data?.length) throw toMemoryError(error);
    return { ok: true };
  } catch {
    await ctx.db.from("gap_decisions").delete().eq("id", id);
    return { ok: false, error: "failed" };
  }
}

async function keepWords(ctx: Ctx, question: string, line: string): Promise<string> {
  const r = await intakeText(ctx, `${question}\n\n${line}`, question);
  if (!r.ok) throw new Error("answer could not be stored");
  return r.sourceId;
}

async function propose(ctx: Ctx, drafts: Draft[], question: string, sourceId: string | null, quote: string): Promise<string> {
  const { data: batch, error } = await ctx.db.from("review_batches").insert({ user_id: ctx.user.id, origin: "blind_spot", source_id: sourceId, title: question.slice(0, 300) }).select("id").single();
  if (error || !batch) throw toMemoryError(error);
  try {
    let previous: string | null = null;
    let chunk: { id: string; quote: string } | null = null;
    if (sourceId) {
      const { data } = await ctx.db.from("source_chunks").select("id, content").eq("source_id", sourceId).order("idx");
      const first = chunkText(quote)[0]?.content.slice(0, 500) ?? "";
      const hit = (data ?? []).find((c) => first.length >= 2 && c.content.includes(first));
      if (hit) chunk = { id: hit.id, quote: first };
    }
    for (const d of drafts) {
      const payload = { ...d.payload, ...(d.fromPrevious ? { from_proposal_id: previous } : {}), ...(sourceId ? { source_id: sourceId } : {}) };
      const ins: { data: { id: string } | null; error: { code?: string; message?: string } | null } = await ctx.db.from("proposals")
        .insert({ user_id: ctx.user.id, batch_id: batch.id, type: d.type, origin: "blind_spot", source_id: sourceId, payload: payload as Json, rationale: question.slice(0, 1000) }).select("id").single();
      if (ins.error || !ins.data) throw toMemoryError(ins.error);
      previous = ins.data.id;
      if (chunk && d.type !== "retraction") {
        const ev = await ctx.db.from("evidence").insert({ user_id: ctx.user.id, subject_proposal_id: ins.data.id, cited_chunk_id: chunk.id, quote: chunk.quote, stance: "supports" });
        if (ev.error) throw toMemoryError(ev.error);
      }
    }
    return batch.id;
  } catch (e) {
    // Clients cannot delete proposals: what was stored is rejected, as in lib/ingest/extract.
    await ctx.db.rpc("reject_batch", { p_batch_id: batch.id });
    throw e;
  }
}
