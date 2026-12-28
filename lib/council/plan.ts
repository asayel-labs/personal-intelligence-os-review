import { ADVISORS, MAX_CALLS, type AdvisorRole, type SessionStatus, type TurnAdvisor, type TurnState } from "./protocol.ts";

/**
 * Step planner and budget accounting — pure, so resumability and the bounds are unit-tested.
 * The planner reads what is already stored and returns only the missing work: a refresh, a
 * timeout or a second tab never repeats a stored step.
 */
export type TurnLite = { id: string; step: number; advisor: TurnAdvisor; state: TurnState; tokensIn: number; tokensOut: number };
export type SessionLite = {
  status: SessionStatus;
  frame: string | null;
  tokensUsed: number;
  tokenBudget: number;
  /** Seated advisors (default: all four) and whether step 3 runs (light council: no). */
  advisors?: readonly AdvisorRole[];
  crossReview?: boolean;
};
export type ProposalLite = { status: "pending" | "approved" | "rejected"; redacted: boolean } | null;

export type HaltReason = "failed" | "redacted" | "calls" | "budget";
export type NextAction =
  | { kind: "frame" }
  | { kind: "assess"; advisors: AdvisorRole[] }
  | { kind: "review"; advisors: AdvisorRole[] }
  | { kind: "map" }
  | { kind: "synthesize" }
  | { kind: "propose" }
  | { kind: "decide" }
  | { kind: "finalize" }
  | { kind: "done" }
  | { kind: "halt"; reason: HaltReason };

/** Every stored turn is one model call, failed ones included (the database caps turns at 10). */
export function callsUsed(turns: TurnLite[]): number {
  return turns.length;
}

export function callsNeeded(action: NextAction): number {
  if (action.kind === "assess" || action.kind === "review") return action.advisors.length;
  if (action.kind === "map" || action.kind === "synthesize") return 1;
  return 0;
}

function missing(turns: TurnLite[], step: number, seated: readonly AdvisorRole[] = ADVISORS): AdvisorRole[] {
  const done = new Set(turns.filter((t) => t.step === step && t.state === "ok").map((t) => t.advisor));
  return seated.filter((a) => !done.has(a));
}

/** Why a session stopped early, read from what is stored (no extra column needed). */
export function haltReason(turns: TurnLite[], proposal: ProposalLite): HaltReason {
  if (turns.some((t) => t.state === "redacted") || proposal?.redacted) return "redacted";
  if (unrecovered(turns)) return "failed";
  if (callsUsed(turns) >= MAX_CALLS && !turns.some((t) => t.step === 5 && t.state === "ok")) return "calls";
  return "budget";
}

/** A failed call whose step (and advisor) has not since succeeded: a resumed, recovered step no longer stops anything. */
function unrecovered(turns: TurnLite[]): boolean {
  const ok = new Set(turns.filter((t) => t.state === "ok").map((t) => `${t.step}:${t.advisor}`));
  return turns.some((t) => t.state === "failed" && !ok.has(`${t.step}:${t.advisor}`));
}

function failedTwice(turns: TurnLite[]): boolean {
  const n = new Map<number, number>();
  for (const t of turns) if (t.state === "failed") n.set(t.step, (n.get(t.step) ?? 0) + 1);
  return [...n.values()].some((k) => k > 1);
}

/**
 * Whether a session stopped by a failed call can continue from its last good step: never twice
 * for the same step, and only when the missing work still fits the call bound (MAX_CALLS counts
 * the failed call too). The token budget is checked again by the runner before any call.
 */
export function resumable(session: SessionLite, turns: TurnLite[], proposal: ProposalLite): boolean {
  if (session.status !== "aborted" || haltReason(turns, proposal) !== "failed" || failedTwice(turns)) return false;
  const next = nextAction({ ...session, status: "running" }, turns, proposal);
  // All the missing work must fit, not just the next step: resuming must never spend calls on a
  // session that would then stop at the bound anyway.
  return next.kind !== "halt" && callsUsed(turns) + callsRemaining(session, turns) <= MAX_CALLS;
}

/** Model calls still needed to reach a synthesis, from what is stored. */
export function callsRemaining(session: SessionLite, turns: TurnLite[]): number {
  const ok = (step: number) => turns.some((t) => t.step === step && t.state === "ok");
  return (
    missing(turns, 2, session.advisors).length +
    (session.crossReview === false ? 0 : missing(turns, 3, session.advisors).length) +
    (ok(4) ? 0 : 1) +
    (ok(5) ? 0 : 1)
  );
}

export function nextAction(session: SessionLite, turns: TurnLite[], proposal: ProposalLite): NextAction {
  if (session.status === "decided") return { kind: "done" };
  if (session.status === "aborted") return { kind: "halt", reason: haltReason(turns, proposal) };
  if (turns.some((t) => t.state === "redacted") || proposal?.redacted) return { kind: "halt", reason: "redacted" };
  // A failed call stops the session. The owner may resume it once per step (`resumable`): the
  // session is set back to running and only the missing work runs again, inside the same call
  // and token bounds. A step that fails twice stays stopped.
  if (unrecovered(turns) && (session.status !== "running" || failedTwice(turns))) return { kind: "halt", reason: "failed" };
  if (session.frame === null) return { kind: "frame" };

  let action: NextAction;
  const assess = missing(turns, 2, session.advisors);
  const review = session.crossReview === false ? [] : missing(turns, 3, session.advisors);
  if (assess.length) action = { kind: "assess", advisors: assess };
  else if (review.length) action = { kind: "review", advisors: review };
  else if (!turns.some((t) => t.step === 4 && t.state === "ok")) action = { kind: "map" };
  else if (!turns.some((t) => t.step === 5 && t.state === "ok")) action = { kind: "synthesize" };
  else if (!proposal) return { kind: "propose" };
  else if (proposal.status === "pending") return { kind: "decide" };
  else return { kind: "finalize" };

  if (callsUsed(turns) + callsNeeded(action) > MAX_CALLS) return { kind: "halt", reason: "calls" };
  return action;
}

// ── Token budget ──────────────────────────────────────────────────────────────

/**
 * Conservative pre-call estimate: 2 characters per token (Arabic tokenizes denser than English)
 * plus the full output cap. Used only to refuse a step that could overrun; the stored count is
 * always the provider-reported usage.
 */
export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 2);
}

export function estimateCall(systemChars: number, promptChars: number, maxTokens: number): number {
  return estimateTokens(systemChars + promptChars) + maxTokens;
}

export function fitsBudget(used: number, budget: number, estimate: number): boolean {
  return used + estimate <= budget;
}

/** Adds reported usage; the stored value never exceeds the budget (DB check), overruns abort. */
export function settle(used: number, budget: number, delta: number): { used: number; exceeded: boolean } {
  const total = used + Math.max(0, Math.round(delta));
  return { used: Math.min(total, budget), exceeded: total > budget };
}

// ── Progress (UI) ─────────────────────────────────────────────────────────────

export type StepProgress = { step: 1 | 2 | 3 | 4 | 5 | 6; state: "done" | "active" | "pending" | "halted"; done: number; total: number };

export function progress(session: SessionLite, turns: TurnLite[], proposal: ProposalLite): StepProgress[] {
  const action = nextAction(session, turns, proposal);
  const ok = (step: number) => turns.filter((t) => t.step === step && t.state === "ok").length;
  const seats = (session.advisors ?? ADVISORS).length;
  const review = session.crossReview !== false;
  const counts: Record<2 | 3 | 4 | 5, number> = { 2: seats, 3: review ? seats : 0, 4: 1, 5: 1 };
  const activeStep: Record<NextAction["kind"], number> = {
    frame: 1, assess: 2, review: 3, map: 4, synthesize: 5, propose: 5, decide: 6, finalize: 6, done: 7, halt: 0,
  };
  const halted = action.kind === "halt";
  let firstOpen = activeStep[action.kind];
  if (halted) {
    firstOpen = session.frame === null ? 1 : ([2, 3, 4, 5] as const).find((s) => (s !== 3 || review) && ok(s) < counts[s]) ?? 6;
  }
  return ([1, 2, 3, 4, 5, 6] as const).filter((step) => step !== 3 || review).map((step) => {
    const total = step === 1 || step === 6 ? 1 : counts[step];
    const done = step === 1 ? (session.frame === null ? 0 : 1) : step === 6 ? (session.status === "decided" ? 1 : 0) : ok(step);
    const state = step < firstOpen || done === total ? "done" : step === firstOpen ? (halted ? "halted" : "active") : "pending";
    return { step, state, done, total };
  });
}
