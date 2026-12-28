import "server-only";
import { createHash } from "node:crypto";
import type { z } from "zod";
import { search } from "@/lib/retrieval/search";
import { knowledgeAt, type Ctx } from "@/lib/memory/service";
import { llmConfigured, structured } from "@/lib/ai/llm";
import { MODELS } from "@/lib/ai/config";
import { AiError, type AiFailure } from "@/lib/ai/errors";
import { assertWithinLimit } from "@/lib/ai/usage";
import { sameStanding, utcDay } from "@/lib/ai/dates";
import { nonce as newNonce } from "@/lib/ai/untrusted";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { Json } from "@/lib/supabase/types";
import ar from "@/lib/i18n/dictionaries/ar";
import en from "@/lib/i18n/dictionaries/en";
import { anonymizePeers } from "./anonymize";
import { addsNothing, pickDirect, replacedSources } from "./direct";
import { mergeSnapshot, pickStanding, STANDING_AFTER, STANDING_MAX } from "./standing";
import { callsNeeded, estimateCall, fitsBudget, nextAction, resumable, settle, type HaltReason, type NextAction } from "./plan";
import {
  DEFAULT_TOKEN_BUDGET, EVIDENCE_MAX_ITEMS, LIGHT_EVIDENCE, LIGHT_TOKEN_BUDGET, STEP_CALL, advisorsFor, modeOf, type CouncilMode, assessmentSchema, mapSchema, reviewSchema, synthesisSchema,
  type AdvisorRole, type Assessment, type DisagreementMap, type EvidenceRef, type PromptInputs, type Review, type StepNo, type Synthesis, type TurnAdvisor, type TurnContent,
} from "./protocol";
import { PROMPT_VERSION, assessmentPrompt, buildFrame, mapPrompt, reviewPrompt, synthesisPrompt, systemPrompt, type NamedAssessment, type NamedReview, type PackItem } from "./prompts";
import { aiAllowed, loadFence } from "@/lib/ai/privacy";
import { checkSynthesis, loadSession, loadSnapshotRecords, okTurn, packFrom, snapshotOf, toLite, type SessionRecord, type TurnRecord } from "./service";

/**
 * Council protocol runner (ARCHITECTURE §7). One action call runs one step; every model call is
 * persisted as its own turn the moment it returns (failed calls too), so a timeout or refresh
 * loses nothing and the next call resumes with only the missing work. A database lease
 * (claim_council_run) guarantees one runner per session, so no step is ever run twice.
 */
const LEASE_SECONDS = 330; // ≥ the page's maxDuration (300 s)
const DICT = { ar, en };

export type RunResult =
  | { status: "ok"; next: NextAction["kind"] }
  | { status: "busy" }
  | { status: "not_found" }
  | { status: "ai_unavailable" }
  | { status: "rate_limited" }
  | { status: "halted"; reason: HaltReason }
  | { status: "done" };

// ── Session creation + step 1 ────────────────────────────────────────────────

export type CreateOptions = { mode?: CouncilMode; fresh?: boolean };

/**
 * Creates a session and runs step 1 (0 calls). If an earlier session asked the same question with
 * the same mode and froze exactly the same evidence, the advisors would see the same inputs: that
 * session is returned instead and the new draft is removed (0 calls). `fresh` skips this.
 */
export async function createSession(ctx: Ctx, question: string, locale: Locale, opts: CreateOptions = {}): Promise<{ id: string; reused: boolean }> {
  const budget = opts.mode === "light" ? LIGHT_TOKEN_BUDGET : DEFAULT_TOKEN_BUDGET;
  const { data, error } = await ctx.db
    .from("council_sessions")
    .insert({ user_id: ctx.user.id, question, token_budget: budget })
    .select("id")
    .single();
  if (error || !data) throw new Error("could not create the council session");
  try {
    const loaded = await loadSession(ctx, data.id);
    if (loaded) await frameStep(ctx, loaded.session, locale);
  } catch {
    // Retrieval failed: the session stays a draft and step 1 runs again on the next advance.
    return { id: data.id, reused: false };
  }
  if (!opts.fresh) {
    const twin = await identicalSession(ctx, data.id, question, budget);
    if (twin) {
      await ctx.db.rpc("delete_council_session", { p_session_id: data.id });
      return { id: twin, reused: true };
    }
  }
  return { id: data.id, reused: false };
}

async function identicalSession(ctx: Ctx, newId: string, question: string, budget: number): Promise<string | null> {
  const { data: mine } = await ctx.db.from("council_sessions").select("evidence_snapshot, frame, created_at").eq("id", newId).maybeSingle();
  if (!mine?.frame) return null;
  const key = JSON.stringify(snapshotOf(mine));
  const { data: prior } = await ctx.db
    .from("council_sessions")
    .select("id, evidence_snapshot, token_budget, created_at")
    .eq("question", question)
    .eq("token_budget", budget)
    .in("status", ["awaiting_decision", "decided"])
    .neq("id", newId)
    .order("created_at", { ascending: false })
    .limit(5);
  const same = (prior ?? []).filter((p) => JSON.stringify(snapshotOf(p)) === key);
  if (!same.length) return null;
  // A session held before a deadline does not answer the same question asked after it.
  const texts = [question, ...[...(await loadSnapshotRecords(ctx, mine)).values()].map((r) => r.text)];
  return same.find((p) => sameStanding(texts, utcDay(p.created_at), utcDay(mine.created_at)))?.id ?? null;
}

/**
 * Step 1, deterministic (0 calls): retrieval runs AS OF the session's creation instant, so the
 * snapshot is exactly "what I knew then" and later citations are validated against that point.
 * Only {type, id} refs are stored, so deleting a cited memory finds and redacts this session.
 */
async function frameStep(ctx: Ctx, session: SessionRecord, locale: Locale) {
  const at = session.created_at;
  // The snapshot only ever feeds model calls: private items never enter it.
  const [{ items }, all, fence] = await Promise.all([
    search(ctx, session.question, { sys: at, valid: at }, { limit: EVIDENCE_MAX_ITEMS, forAi: true }),
    knowledgeAt(ctx, { sys: at, valid: at }),
    loadFence(ctx.db),
  ]);
  const known = all.filter((k) => aiAllowed(fence, { memoryId: k.memory_id, versionId: k.version_id }));
  // What the question names comes first, then the ranked search. A source excerpt that says
  // the same as a record already in the pack is left out: it would take the place of something new.
  const hits: EvidenceRef[] = pickDirect(known, session.question);
  const textOf = new Map(known.map((k) => [k.version_id, `${k.title} ${k.content}`]));
  const seen = new Set(hits.map((r) => `${r.type}:${r.id}`));
  const texts = hits.map((r) => textOf.get(r.id) ?? "");
  const picked = known.filter((k) => seen.has(`version:${k.version_id}`)).map((k) => k.memory_id);
  const { data: versions, error: versionsError } = picked.length
    ? await ctx.db.from("memory_versions").select("id, source_id").in("memory_id", picked).lte("sys_from", at)
    : { data: [], error: null };
  if (versionsError) throw new Error("could not read the versions behind the pack");
  const replaced = replacedSources(versions ?? [], new Set(known.map((k) => k.version_id)));
  for (const it of items) {
    if (hits.length >= EVIDENCE_MAX_ITEMS) break;
    if (it.ref.type === "chunk" && it.sourceId && replaced.has(it.sourceId)) continue;
    const key = `${it.ref.type}:${it.ref.id}`;
    if (seen.has(key) || (it.ref.type === "chunk" && texts.some((t) => addsNothing(it.text, t)))) continue;
    seen.add(key);
    hits.push(it.ref);
    texts.push(it.text);
  }
  // The owner's own goals, preferences and beliefs at that instant: cited like any evidence.
  // Only the hits placed ahead of it count as already there: a goal further down could still be cut.
  const hitVersions = new Set(hits.slice(0, STANDING_AFTER).filter((r) => r.type === "version").map((r) => r.id));
  const standing = pickStanding(known, session.question, hitVersions, STANDING_MAX);
  const refs = mergeSnapshot(hits, standing, EVIDENCE_MAX_ITEMS);
  const date = new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeZone: "UTC" }).format(new Date(at));
  const frame = buildFrame(DICT[locale].council.frameTemplate, session.question, refs.length, date);
  const { error } = await ctx.db
    .from("council_sessions")
    .update({ frame, evidence_snapshot: refs as unknown as Json, status: "running" })
    .eq("id", session.id)
    .is("frame", null);
  if (error) throw new Error("could not store the frame");
}

// ── One step per call ─────────────────────────────────────────────────────────

export async function runNextStep(ctx: Ctx, sessionId: string, locale: Locale): Promise<RunResult> {
  const { data: token, error } = await ctx.db.rpc("claim_council_run", { p_session_id: sessionId, p_seconds: LEASE_SECONDS });
  if (error) throw new Error("could not claim the council session");
  if (!token) {
    const loaded = await loadSession(ctx, sessionId);
    if (!loaded) return { status: "not_found" };
    if (loaded.session.status === "decided") return { status: "done" };
    if (loaded.session.status === "aborted") {
      const l = toLite(loaded.session, loaded.turns, loaded.proposal);
      const a = nextAction(l.s, l.t, l.p);
      return a.kind === "halt" ? { status: "halted", reason: a.reason } : { status: "done" };
    }
    return { status: "busy" };
  }
  try {
    return await runClaimed(ctx, sessionId, locale);
  } finally {
    await ctx.db.from("council_sessions").update({ run_lease: null, run_lease_until: null }).eq("id", sessionId).eq("run_lease", token);
  }
}

async function runClaimed(ctx: Ctx, sessionId: string, locale: Locale): Promise<RunResult> {
  const loaded = await loadSession(ctx, sessionId);
  if (!loaded) return { status: "not_found" };
  const { session, turns, proposal } = loaded;
  const lite = toLite(session, turns, proposal);
  const action = nextAction(lite.s, lite.t, lite.p);

  switch (action.kind) {
    case "done":
      return { status: "done" };
    case "decide":
      return { status: "ok", next: "decide" };
    case "halt":
      if (session.status !== "aborted") await setStatus(ctx, sessionId, "aborted");
      return { status: "halted", reason: action.reason };
    case "frame":
      await frameStep(ctx, session, locale);
      return { status: "ok", next: "assess" };
    case "propose":
      await proposeStep(ctx, session, turns, locale);
      return { status: "ok", next: "decide" };
    case "finalize":
      await finalize(ctx, sessionId);
      return { status: "done" };
  }

  // Model steps from here on. Checks that spend no call never abort the session.
  if (!llmConfigured(ctx.user.id)) return { status: "ai_unavailable" };
  try {
    await assertWithinLimit(ctx.db, "council", callsNeeded(action));
  } catch (e) {
    if (e instanceof AiError) return e.reason === "rate_limited" ? { status: "rate_limited" } : { status: "ai_unavailable" };
    throw e;
  }

  const records = await loadSnapshotRecords(ctx, session);
  // An item made private after the snapshot was frozen is dropped from every later step.
  const fence = await loadFence(ctx.db);
  for (const [key, r] of records) if (!aiAllowed(fence, { memoryId: r.memoryId, ref: { type: r.type, id: r.id } })) records.delete(key);
  const mode = modeOf(session.token_budget);
  const pack = packFrom(snapshotOf(session), records, mode === "light" ? { question: session.question, ...LIGHT_EVIDENCE } : undefined);
  const frame = session.frame ?? session.question;
  const calls = buildCalls(action, { sessionId, frame, pack, today: utcDay(session.created_at), turns, seated: advisorsFor(mode, session.question) });

  const estimate = calls.reduce((n, c) => n + estimateCall(c.system.length, c.prompt.length, STEP_CALL[c.step].maxTokens), 0);
  if (!fitsBudget(session.tokens_used, session.token_budget, estimate)) {
    await setStatus(ctx, sessionId, "aborted"); // refuse to start a step that could overrun
    return { status: "halted", reason: "budget" };
  }

  const outcome = await executeCalls(ctx, session, calls);
  if (outcome.exceeded || outcome.failed) {
    await setStatus(ctx, sessionId, "aborted");
    return { status: "halted", reason: outcome.failed ? "failed" : "budget" };
  }
  if (action.kind === "synthesize") {
    const fresh = await loadSession(ctx, sessionId);
    if (fresh) await proposeStep(ctx, fresh.session, fresh.turns, locale);
    return { status: "ok", next: "decide" };
  }
  const after = await loadSession(ctx, sessionId);
  if (!after) return { status: "not_found" };
  const l = toLite(after.session, after.turns, after.proposal);
  return { status: "ok", next: nextAction(l.s, l.t, l.p).kind };
}

/**
 * Continue a session stopped by a failed call from its last good step (once per step, inside the
 * call bound: `resumable`). Stored turns are kept; only the missing work runs again, through the
 * same budget, privacy and verification checks. Returns false when it cannot continue.
 */
export async function resumeSession(ctx: Ctx, sessionId: string): Promise<boolean> {
  const loaded = await loadSession(ctx, sessionId);
  if (!loaded) return false;
  const l = toLite(loaded.session, loaded.turns, loaded.proposal);
  if (!resumable(l.s, l.t, l.p)) return false;
  await setStatus(ctx, sessionId, "running");
  return true;
}

async function setStatus(
  ctx: Ctx,
  id: string,
  status: "running" | "awaiting_decision" | "aborted" | "decided",
  extra: Partial<Pick<SessionRecord, "decision_memory_id" | "decided_at">> = {},
) {
  const { error } = await ctx.db.from("council_sessions").update({ status, ...extra }).eq("id", id);
  if (error) throw new Error("could not update the council session");
}

// ── Call construction (inputs recorded by id) ─────────────────────

type CallSpec = {
  step: StepNo;
  advisor: TurnAdvisor;
  system: string;
  prompt: string;
  schema: z.ZodType;
  inputs: PromptInputs;
};

function inputsFor(pack: PackItem[], peers: PromptInputs["peers"], prompt: string, system: string, nonce: string, step: StepNo): PromptInputs {
  return {
    frame: true,
    evidence: pack.map((p) => p.ref),
    peers,
    prompt_version: PROMPT_VERSION,
    prompt_sha256: createHash("sha256").update(`${system}\n\n${prompt}`).digest("hex"),
    nonce,
    model: MODELS[STEP_CALL[step].model],
  };
}

function step2Outputs(turns: TurnRecord[]) {
  const out = new Map<AdvisorRole, { turnId: string; a: Assessment }>();
  for (const t of turns) {
    if (t.step !== 2) continue;
    const ok = okTurn<Assessment>(t);
    if (ok) out.set(t.advisor as AdvisorRole, { turnId: t.id, a: ok.output });
  }
  return out;
}

function namedReviews(turns: TurnRecord[], assessments: Map<AdvisorRole, { turnId: string; a: Assessment }>): { named: NamedReview[]; ids: string[] } {
  const byTurn = new Map([...assessments].map(([advisor, v]) => [v.turnId, advisor]));
  const named: NamedReview[] = [];
  const ids: string[] = [];
  for (const t of turns) {
    if (t.step !== 3) continue;
    const ok = okTurn<Review>(t);
    if (!ok) continue;
    const peer = ok.inputs?.peers.find((p) => p.label === ok.output.strongest_opposing.peer);
    named.push({ advisor: t.advisor as AdvisorRole, review: ok.output, opposing: peer ? byTurn.get(peer.turn_id) ?? null : null });
    ids.push(t.id);
  }
  return { named, ids };
}

function buildCalls(action: NextAction, ctx: { sessionId: string; frame: string; pack: PackItem[]; today: string; turns: TurnRecord[]; seated: AdvisorRole[] }): CallSpec[] {
  const { frame, pack, today, turns } = ctx;
  if (action.kind === "assess") {
    return action.advisors.map((advisor) => {
      const nonce = newNonce();
      const system = systemPrompt(2);
      const prompt = assessmentPrompt({ frame, pack, today, nonce, advisor });
      return { step: 2, advisor, system, prompt, schema: assessmentSchema, inputs: inputsFor(pack, [], prompt, system, nonce, 2) };
    });
  }
  const assessments = step2Outputs(turns);
  const all = ctx.seated.map((advisor) => ({ advisor, turnId: assessments.get(advisor)!.turnId, content: assessments.get(advisor)!.a }));
  if (action.kind === "review") {
    return action.advisors.map((advisor) => {
      const nonce = newNonce();
      const peers = anonymizePeers(advisor, all, ctx.sessionId);
      const system = systemPrompt(3);
      const prompt = reviewPrompt({ frame, pack, today, nonce, advisor, own: assessments.get(advisor)!.a, peers });
      const recorded = [{ label: advisor, turn_id: assessments.get(advisor)!.turnId }, ...peers.map((p) => ({ label: p.label, turn_id: p.turnId }))];
      return { step: 3, advisor, system, prompt, schema: reviewSchema, inputs: inputsFor(pack, recorded, prompt, system, nonce, 3) };
    });
  }
  const named: NamedAssessment[] = all.map((x) => ({ advisor: x.advisor, assessment: x.content }));
  const reviews = namedReviews(turns, assessments);
  const transcriptPeers = [
    ...all.map((x) => ({ label: x.advisor, turn_id: x.turnId })),
    ...turns.filter((t) => reviews.ids.includes(t.id)).map((t) => ({ label: t.advisor as TurnAdvisor, turn_id: t.id })),
  ];
  const nonce = newNonce();
  if (action.kind === "map") {
    const system = systemPrompt(4);
    const prompt = mapPrompt({ frame, nonce, assessments: named, reviews: reviews.named });
    return [{ step: 4, advisor: "system", system, prompt, schema: mapSchema, inputs: inputsFor([], transcriptPeers, prompt, system, nonce, 4) }];
  }
  if (action.kind === "synthesize") {
    const mapTurn = turns.find((t) => t.step === 4 && okTurn(t));
    const map = okTurn<DisagreementMap>(mapTurn!)!.output;
    const system = systemPrompt(5);
    const prompt = synthesisPrompt({ frame, pack, today, nonce, assessments: named, reviews: reviews.named, map });
    const peers = [...transcriptPeers, { label: "system" as const, turn_id: mapTurn!.id }];
    return [{ step: 5, advisor: "chair", system, prompt, schema: synthesisSchema, inputs: inputsFor(pack, peers, prompt, system, nonce, 5) }];
  }
  return [];
}

// ── Execution with per-call persistence and budget accounting ────────────────

async function executeCalls(ctx: Ctx, session: SessionRecord, calls: CallSpec[]): Promise<{ failed: boolean; exceeded: boolean }> {
  let used = session.tokens_used;
  let exceeded = false;
  let failed = false;
  let queue: Promise<unknown> = Promise.resolve();
  // Writes are serialized so the stored tokens_used only ever grows, in order.
  const record = (fn: () => Promise<unknown>) => (queue = queue.then(fn, fn));

  await Promise.all(
    calls.map(async (call) => {
      const cfg = STEP_CALL[call.step];
      let content: TurnContent;
      let tokensIn = 0;
      let tokensOut = 0;
      try {
        const res = await structured({
          db: ctx.db, userId: ctx.user.id, kind: "council", model: MODELS[cfg.model], system: call.system, prompt: call.prompt,
          schema: call.schema, maxTokens: cfg.maxTokens, effort: cfg.effort, timeoutMs: cfg.timeoutMs,
          // Opaque per-session key: the four calls of steps 2 and 3 share system + frame + pack.
          cacheKey: `council-${createHash("sha256").update(session.id).digest("hex").slice(0, 24)}`,
        });
        tokensIn = res.tokensIn;
        tokensOut = res.tokensOut;
        content = {
          v: 1, status: "ok", inputs: call.inputs, output: res.data as Assessment | Review | DisagreementMap | Synthesis,
          usage: { cached_in: res.cachedIn },
        };
      } catch (e) {
        failed = true;
        // Reason codes and field paths only (never content).
        console.error("council call failed", call.step, e instanceof AiError ? `${e.reason}: ${e.message}` : "unexpected");
        const reason: AiFailure = e instanceof AiError ? e.reason : "upstream";
        if (e instanceof AiError && e.usage) ({ tokensIn, tokensOut } = e.usage);
        content = { v: 1, status: "failed", inputs: call.inputs, failure: reason };
      }
      await record(async () => {
        const s = settle(used, session.token_budget, tokensIn + tokensOut);
        used = s.used;
        exceeded ||= s.exceeded;
        const { error: turnErr } = await ctx.db.from("council_turns").insert({
          user_id: ctx.user.id, session_id: session.id, step: call.step, advisor: call.advisor,
          content: content as unknown as Json, tokens_in: tokensIn, tokens_out: tokensOut,
        });
        if (turnErr) console.error("council turn insert refused", turnErr.code);
        if (turnErr) failed = true; // e.g. the database refused an 11th turn: stop, never retry
        await ctx.db.from("council_sessions").update({ tokens_used: used }).eq("id", session.id);
      });
    }),
  );
  await queue;
  return { failed, exceeded };
}

// ── Step 5 → proposal (AI output never becomes knowledge without approval) ────

async function proposeStep(ctx: Ctx, session: SessionRecord, turns: TurnRecord[], locale: Locale) {
  const chair = turns.find((t) => t.step === 5 && okTurn(t));
  const synthesis = chair ? okTurn<Synthesis>(chair)?.output : undefined;
  if (!synthesis) throw new Error("no synthesis to propose");
  const records = await loadSnapshotRecords(ctx, session);
  const checked = checkSynthesis(synthesis.claims, records);

  const { data: batch, error: bErr } = await ctx.db
    .from("review_batches")
    .insert({ user_id: ctx.user.id, origin: "council", title: session.question.slice(0, 300) })
    .select("id")
    .single();
  if (bErr || !batch) throw new Error("could not create the review batch");
  const payload = {
    kind: "decision",
    title: synthesis.decision.title.slice(0, 300),
    content: synthesis.decision.statement,
    epistemic_status: "decision",
    reason: DICT[locale].council.decisionReason,
    council_session_id: session.id,
  };
  const { data: prop, error: pErr } = await ctx.db
    .from("proposals")
    .insert({ user_id: ctx.user.id, batch_id: batch.id, type: "decision", origin: "council", payload, rationale: synthesis.recommendation.slice(0, 2000) })
    .select("id")
    .single();
  if (pErr || !prop) {
    await ctx.db.from("review_batches").delete().eq("id", batch.id);
    throw new Error("could not create the decision proposal");
  }
  // Provenance: only citations that passed layer 1; approve_proposal copies them onto the decision version.
  const seen = new Set<string>();
  const rows = checked.flatMap((c) =>
    c.citations
      .filter((x) => x.ok)
      .filter((x) => {
        const k = `${x.type}:${x.id}:${x.quote ?? ""}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map((x) => ({
        user_id: ctx.user.id, subject_proposal_id: prop.id,
        cited_version_id: x.type === "version" ? x.id : null, cited_chunk_id: x.type === "chunk" ? x.id : null,
        quote: x.quote ?? null, stance: "supports" as const,
      })),
  );
  if (rows.length) {
    const { error } = await ctx.db.from("evidence").insert(rows);
    if (error) throw new Error("could not record the decision's evidence");
  }
  await setStatus(ctx, session.id, "awaiting_decision");
}

/** Step 6 bookkeeping once the proposal is decided (also heals an interrupted approve/reject). */
export async function finalize(ctx: Ctx, sessionId: string) {
  const loaded = await loadSession(ctx, sessionId);
  if (!loaded?.proposal || loaded.proposal.status === "pending") return;
  const applied = loaded.proposal.applied as { memory_id?: string } | null;
  const memoryId = loaded.proposal.status === "approved" ? applied?.memory_id ?? null : null;
  await setStatus(ctx, sessionId, "decided", { decision_memory_id: memoryId, decided_at: loaded.session.decided_at ?? new Date().toISOString() });
}
