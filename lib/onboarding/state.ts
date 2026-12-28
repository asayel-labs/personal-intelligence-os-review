import { z } from "zod";

/**
 * Onboarding progress, stored in profiles.onboarding_state (jsonb). Pure: no I/O.
 * Loadable by Node's type stripping (no enums, namespaces or parameter properties).
 *
 * The stored value is untrusted (clients may update the column): it is always parsed with zod and
 * anything malformed falls back to a fresh state instead of failing the page.
 */
export const STEPS = ["intro", "goals", "import", "review", "brain"] as const;
export type Step = (typeof STEPS)[number];

/** Review batches recorded for the review step; older ones beyond this are dropped. */
export const MAX_BATCHES = 20;
/** Step 1 is a short introduction, not a document (documents go through step 3). */
export const INTRO_MAX_CHARS = 4000;

const step = z.enum(STEPS);
const iso = z.string().datetime({ offset: true });

export const onboardingStateSchema = z.object({
  step: step,
  completed: z.array(step).max(STEPS.length),
  skipped: z.array(step).max(STEPS.length),
  batchIds: z.array(z.string().uuid()).max(MAX_BATCHES),
  started_at: iso.nullable(),
  finished_at: iso.nullable(),
});
export type OnboardingState = z.infer<typeof onboardingStateSchema>;

export const OPS = ["next", "skip", "back", "skip_all", "restart"] as const;
export type Op = (typeof OPS)[number];
/** What the client sends: the operation and the step it was looking at (stale clicks are ignored). */
export const opInputSchema = z.object({ op: z.enum(OPS), step: step });

export function initialState(): OnboardingState {
  return { step: "intro", completed: [], skipped: [], batchIds: [], started_at: null, finished_at: null };
}

const uniq = <T>(xs: readonly T[]) => [...new Set(xs)];
const ordered = (xs: readonly Step[]) => STEPS.filter((s) => xs.includes(s));

/** Canonical form: known steps in flow order, no duplicates, a step is never both completed and skipped. */
function normalize(s: OnboardingState): OnboardingState {
  const completed = ordered(s.completed);
  return {
    ...s,
    completed,
    skipped: ordered(s.skipped.filter((x) => !completed.includes(x))),
    batchIds: uniq(s.batchIds).slice(-MAX_BATCHES),
  };
}

/** Parses the stored jsonb. `{}` (the column default), null, or anything invalid → a fresh state. */
export function parseState(raw: unknown): OnboardingState {
  const parsed = onboardingStateSchema.safeParse(raw);
  return parsed.success ? normalize(parsed.data) : initialState();
}

export const stepIndex = (s: Step) => STEPS.indexOf(s);
export const nextStep = (s: Step): Step | null => STEPS[stepIndex(s) + 1] ?? null;
export const prevStep = (s: Step): Step | null => STEPS[stepIndex(s) - 1] ?? null;
export const isFinished = (s: OnboardingState) => s.finished_at !== null;

const started = (s: OnboardingState, now: string): OnboardingState => (s.started_at ? s : { ...s, started_at: now });

/** Marks `at` completed and moves on; completing the last step finishes onboarding. */
export function complete(s: OnboardingState, at: Step, now: string): OnboardingState {
  const base = started(s, now);
  const next = nextStep(at);
  return normalize({
    ...base,
    completed: [...base.completed, at],
    skipped: base.skipped.filter((x) => x !== at),
    step: next ?? at,
    finished_at: next ? base.finished_at : (base.finished_at ?? now),
  });
}

/** Skips `at` (a step already completed stays completed) and moves on; skipping the last step finishes. */
export function skip(s: OnboardingState, at: Step, now: string): OnboardingState {
  const base = started(s, now);
  const next = nextStep(at);
  return normalize({
    ...base,
    skipped: base.completed.includes(at) ? base.skipped : [...base.skipped, at],
    step: next ?? at,
    finished_at: next ? base.finished_at : (base.finished_at ?? now),
  });
}

export function back(s: OnboardingState, at: Step): OnboardingState {
  return { ...s, step: prevStep(at) ?? at };
}

/** "Skip the rest": every step not completed is skipped and onboarding is finished. */
export function skipAll(s: OnboardingState, now: string): OnboardingState {
  const base = started(s, now);
  return normalize({
    ...base,
    skipped: STEPS.filter((x) => !base.completed.includes(x)),
    finished_at: base.finished_at ?? now,
  });
}

/** Records a review batch for the review step (idempotent; newest kept when over the cap). */
export function addBatch(s: OnboardingState, batchId: string, now: string): OnboardingState {
  const base = started(s, now);
  return normalize({ ...base, batchIds: [...base.batchIds.filter((b) => b !== batchId), batchId] });
}

/**
 * Applies one client operation. `at` is the step the client was showing: if it is not the current
 * step (a double click, a second tab, a stale page), nothing changes, so no step is ever skipped twice.
 * skip_all and restart do not depend on the current step.
 */
export function applyOp(s: OnboardingState, op: Op, at: Step, now: string): { state: OnboardingState; changed: boolean } {
  if (op === "restart") return { state: { ...initialState(), started_at: now }, changed: true };
  if (op === "skip_all") return isFinished(s) ? { state: s, changed: false } : { state: skipAll(s, now), changed: true };
  if (isFinished(s) || at !== s.step) return { state: s, changed: false };
  if (op === "next") return { state: complete(s, at, now), changed: true };
  if (op === "skip") return { state: skip(s, at, now), changed: true };
  if (op === "back") {
    const state = back(s, at);
    return { state, changed: state.step !== s.step };
  }
  return { state: s, changed: false };
}

/** Status of one step for the progress list. */
export function stepStatus(s: OnboardingState, x: Step): "done" | "skipped" | "current" | "upcoming" {
  if (!isFinished(s) && s.step === x) return "current";
  if (s.completed.includes(x)) return "done";
  if (s.skipped.includes(x)) return "skipped";
  return "upcoming";
}

/**
 * Today shows the onboarding invitation while onboarding is not finished and either the account has
 * no memories yet or the user has already started (so a half-done onboarding can be resumed).
 */
export function shouldInvite(s: OnboardingState, memoryCount: number): boolean {
  if (isFinished(s)) return false;
  return memoryCount === 0 || s.started_at !== null;
}
