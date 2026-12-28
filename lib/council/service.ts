import "server-only";
import { todaysVersions } from "@/lib/memory/current";
import type { Ctx } from "@/lib/memory/service";
import { loadCitedRecords } from "@/lib/evidence/records";
import { checkCitation, validateClaims } from "@/lib/evidence/validate";
import type { CheckedClaim, CitationCheck, Citation, CitedRecord, Claim } from "@/lib/evidence/types";
import type { CouncilSessionRow, CouncilTurnRow, Json } from "@/lib/supabase/types";
import { type ProposalLite, type SessionLite, type TurnLite } from "./plan";
import { focusPack } from "./excerpt";
import { advisorsFor, modeOf, snapshotSchema, legacyOutput, turnState, type EvidenceRef, type PromptInputs, type SessionStatus, type TurnAdvisor, type TurnContent } from "./protocol";
import type { PackItem } from "./prompts";

/**
 * Council reads: one session with its turns, its decision proposal and its frozen evidence.
 * Everything goes through the user's own client (RLS). Citations are re-validated (layer 1,
 * deterministic) on read, against the records as visible when the session started.
 */
export type SessionRecord = Pick<
  CouncilSessionRow,
  "id" | "question" | "frame" | "evidence_snapshot" | "status" | "token_budget" | "tokens_used" | "decision_memory_id" | "created_at" | "decided_at" | "run_lease_until"
>;
export type TurnRecord = Pick<CouncilTurnRow, "id" | "step" | "advisor" | "content" | "tokens_in" | "tokens_out" | "created_at">;
export type ProposalRecord = { id: string; status: "pending" | "approved" | "rejected"; payload: Json; applied: Json | null; batch_id: string | null; redacted_at: string | null };

const SESSION_COLS = "id, question, frame, evidence_snapshot, status, token_budget, tokens_used, decision_memory_id, created_at, decided_at, run_lease_until";

export async function loadSession(ctx: Ctx, id: string) {
  const { data: session, error } = await ctx.db.from("council_sessions").select(SESSION_COLS).eq("id", id).maybeSingle();
  if (error) throw new Error("could not load the council session");
  if (!session) return null;
  const [{ data: turns, error: tErr }, proposal] = await Promise.all([
    ctx.db.from("council_turns").select("id, step, advisor, content, tokens_in, tokens_out, created_at").eq("session_id", id).order("created_at").order("id"),
    findProposal(ctx, id),
  ]);
  if (tErr) throw new Error("could not load council turns");
  return { session: session as SessionRecord, turns: (turns ?? []) as TurnRecord[], proposal };
}

/** The decision proposal is found by the session id kept in its payload (redaction removes both). */
export async function findProposal(ctx: Ctx, sessionId: string): Promise<ProposalRecord | null> {
  const { data, error } = await ctx.db
    .from("proposals")
    .select("id, status, payload, applied, batch_id, redacted_at")
    .eq("origin", "council")
    .eq("type", "decision")
    .contains("payload", { council_session_id: sessionId })
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error("could not load the decision proposal");
  return (data?.[0] as ProposalRecord | undefined) ?? null;
}

export function snapshotOf(session: Pick<SessionRecord, "evidence_snapshot">): EvidenceRef[] {
  const parsed = snapshotSchema.safeParse(session.evidence_snapshot);
  return parsed.success ? parsed.data : [];
}

export function toLite(session: SessionRecord, turns: TurnRecord[], proposal: ProposalRecord | null): { s: SessionLite; t: TurnLite[]; p: ProposalLite } {
  return {
    s: {
      status: session.status as SessionStatus, frame: session.frame, tokensUsed: session.tokens_used, tokenBudget: session.token_budget,
      advisors: advisorsFor(modeOf(session.token_budget), session.question),
      crossReview: modeOf(session.token_budget) === "full",
    },
    t: turns.map((x) => ({ id: x.id, step: x.step, advisor: x.advisor as TurnAdvisor, state: turnState(x.content), tokensIn: x.tokens_in, tokensOut: x.tokens_out })),
    p: proposal ? { status: proposal.status, redacted: proposal.redacted_at !== null } : null,
  };
}

/** Records of the frozen evidence, visible as of the moment the session started. */
export async function loadSnapshotRecords(ctx: Ctx, session: Pick<SessionRecord, "evidence_snapshot" | "created_at">): Promise<Map<string, CitedRecord>> {
  const refs = snapshotOf(session);
  if (refs.length === 0) return new Map();
  const probe: Claim[] = [{ text: "snapshot", kind: "inference", citations: refs }];
  return loadCitedRecords(ctx.db, probe, session.created_at);
}

export function packFrom(refs: EvidenceRef[], records: Map<string, CitedRecord>, focus?: { question: string; items: number; chars: number }): PackItem[] {
  const out: PackItem[] = [];
  for (const ref of refs) {
    const r = records.get(`${ref.type}:${ref.id}`);
    if (r && r.visibleAtAsOf) out.push({ ref, title: r.title ?? "", text: r.text });
  }
  // Light council: fewer items, each cut to the passage matching the question best. Quotes stay
  // verbatim substrings of the full record, so citation checks are unchanged.
  return focus ? focusPack(out, focus.question, focus) : out;
}

/** Layer 1 for advisor citations: only ids in the frozen pack can pass. */
export function checkRefs(citations: Citation[], records: Map<string, CitedRecord>): CitationCheck[] {
  return citations.map((c) => checkCitation(c, records, false));
}

/** Layer 1 for the chair's claims. Layer 2 is not run here: see `council` notes. */
export function checkSynthesis(claims: Claim[], records: Map<string, CitedRecord>): CheckedClaim[] {
  return validateClaims(claims, records).map((c) => (c.kind === "missing" ? c : { ...c, support: "unchecked" as const }));
}

/** A stored ok turn. `inputs` is null only for pre-v1 demo turns, which recorded none. */
export function okTurn<T>(turn: TurnRecord): { output: T; inputs: PromptInputs | null } | null {
  const c = turn.content as unknown as TurnContent;
  if (turnState(c) !== "ok") return null;
  if (!("status" in c)) return { output: legacyOutput(c) as T, inputs: null };
  const ok = c as Extract<TurnContent, { status: "ok" }>;
  return { output: ok.output as T, inputs: ok.inputs };
}

export type SessionListItem = { id: string; question: string; status: SessionStatus; created_at: string; decided_at: string | null; decision: { memoryId: string; title: string | null } | null };

/** Decision log: newest first, with the decision memory's current title (read live, so deletions show). */
export async function listSessions(ctx: Ctx, limit = 50): Promise<SessionListItem[]> {
  const { data, error } = await ctx.db
    .from("council_sessions")
    .select("id, question, status, created_at, decided_at, decision_memory_id")
    .order("created_at", { ascending: false })
    .limit(Math.min(limit, 100));
  if (error) throw new Error("could not load council sessions");
  const rows = data ?? [];
  const memIds = rows.map((r) => r.decision_memory_id).filter((m): m is string => Boolean(m));
  const titles = new Map<string, string | null>();
  if (memIds.length) {
    const { data: vers } = await ctx.db.from("memory_versions").select("memory_id, title, valid_from, sys_from").in("memory_id", memIds).is("sys_to", null).eq("retracted", false);
    for (const [id, v] of todaysVersions(vers ?? [])) titles.set(id, v.title);
  }
  return rows.map((r) => ({
    id: r.id,
    question: r.question,
    status: r.status as SessionStatus,
    created_at: r.created_at,
    decided_at: r.decided_at,
    decision: r.decision_memory_id ? { memoryId: r.decision_memory_id, title: titles.get(r.decision_memory_id) ?? null } : null,
  }));
}
