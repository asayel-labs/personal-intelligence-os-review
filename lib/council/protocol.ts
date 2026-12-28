import { z } from "zod";
import { citationList, claimSchema } from "../evidence/types.ts";

/**
 * Council Room protocol (ARCHITECTURE §7) — constants, step output schemas and stored turn shapes.
 * Pure module (no server-only imports) so the planner, budget and prompts are unit-testable.
 *
 *   1 frame + evidence snapshot   0 calls  (deterministic; stored on council_sessions)
 *   2 independent assessments     4 calls  (each sees ONLY the frame + evidence pack)
 *   3 anonymized cross-review     4 calls  (each sees the other three, shuffled, without names)
 *   4 disagreement map            1 call
 *   5 chair synthesis             1 call   (pure judge, Evidence format, layer-1 validated)
 *   6 user decision               0 calls  (proposal → approve_proposal → decision memory)
 */
export const ADVISORS = ["strategic", "technical", "critical", "creative"] as const;
export type AdvisorRole = (typeof ADVISORS)[number];
export type TurnAdvisor = AdvisorRole | "system" | "chair";

/** Hard bound per session. Equals the planned calls: there is no retry headroom. */
export const MAX_CALLS = 10;
export const PLANNED_CALLS = { 2: 4, 3: 4, 4: 1, 5: 1 } as const;

/** Default per-session token ceiling (council_sessions.token_budget, allowed 1 000–200 000). */
export const DEFAULT_TOKEN_BUDGET = 160_000;

// ── Light council ─────────────────────────────────────────────────────
// Two advisors (the critic plus the role the question leans towards), no cross-review, a smaller
// evidence pack: 2 + 1 + 1 = 4 calls instead of 10. Chosen by the owner per session; the full
// council stays the default. Its quality against the full council has NOT been evaluated (an eval
// run spends paid calls and needs approval), so the UI presents it as a cheaper, narrower option.
// The mode is carried by the session's token budget (no schema change): exactly this value = light.
export const COUNCIL_MODES = ["full", "light"] as const;
export type CouncilMode = (typeof COUNCIL_MODES)[number];
export const LIGHT_TOKEN_BUDGET = 40_000;
/** All 8 frozen items, each cut to its relevant passage: reading only the first 5 hid the owner's own
 *  decision while the page listed it as read. */
export const LIGHT_EVIDENCE = { items: 8, chars: 500 } as const;
/** Planned calls of a light session: 2 assessments + map + synthesis. */
export const LIGHT_CALLS = 4;

export function modeOf(tokenBudget: number): CouncilMode {
  return tokenBudget === LIGHT_TOKEN_BUDGET ? "light" : "full";
}

const LEANINGS: [AdvisorRole, RegExp][] = [
  ["technical", /تقني|برمج|كود|نظام|بيانات|خوارزم|قاعدة|تطبيق|أداء|امان|أمان|سيرفر|خادم|\b(?:api|code|tech|software|data|stack|bug|server|database)\b/giu],
  ["creative", /فكر|تصميم|ابداع|إبداع|قصة|محتوى|هوية|فن|كتاب|\b(?:design|creative|idea|brand|content|story)\b/giu],
];

/** Advisors of a session: all four, or (light) the critic plus the best-matching role (strategic on ties). */
export function advisorsFor(mode: CouncilMode, question: string): AdvisorRole[] {
  if (mode === "full") return [...ADVISORS];
  let best: AdvisorRole = "strategic";
  let top = 0;
  for (const [role, re] of LEANINGS) {
    const n = (question.match(re) ?? []).length;
    if (n > top) [best, top] = [role, n];
  }
  return ADVISORS.filter((a) => a === best || a === "critical");
}
export const QUESTION_MAX = 2000;

/** Evidence pack: frozen ids, bounded size. */
export const EVIDENCE_MAX_ITEMS = 8;
export const EVIDENCE_ITEM_CHARS = 1200;

export type StepNo = 2 | 3 | 4 | 5;
export type StepCall = { model: "reasoning" | "fast"; maxTokens: number; effort: "low" | "medium"; timeoutMs: number };

/** Per-call caps. Advisors and the chair reason (Sonnet-class); review and mapping are lighter. */
export const STEP_CALL: Record<StepNo, StepCall> = {
  2: { model: "reasoning", maxTokens: 1500, effort: "medium", timeoutMs: 90_000 },
  3: { model: "fast", maxTokens: 1200, effort: "low", timeoutMs: 60_000 },
  4: { model: "fast", maxTokens: 1800, effort: "low", timeoutMs: 60_000 },
  5: { model: "reasoning", maxTokens: 4000, effort: "medium", timeoutMs: 120_000 },
};

export const SESSION_STATUSES = ["draft", "running", "awaiting_decision", "decided", "aborted"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const evidenceRefSchema = z.object({ type: z.enum(["version", "chunk"]), id: z.string().uuid() });
export type EvidenceRef = z.infer<typeof evidenceRefSchema>;
export const snapshotSchema = z.array(evidenceRefSchema).max(EVIDENCE_MAX_ITEMS);

// ── Step outputs (model-facing schemas; every field bounded) ─────────────────

const text = (max: number) => z.string().min(1).max(max);

export const assessmentSchema = z.object({
  position: text(700),
  arguments: z
    .array(z.object({ text: text(700), citations: citationList(4) }))
    .min(1)
    .max(3),
  key_assumption: text(500),
  would_change_mind: text(500),
});
export type Assessment = z.infer<typeof assessmentSchema>;

export const PEER_LABELS = ["A", "B", "C"] as const;
export type PeerLabel = (typeof PEER_LABELS)[number];

export const reviewSchema = z.object({
  strongest_opposing: z.object({ peer: z.enum(PEER_LABELS), argument: text(700) }),
  response: z.enum(["concede", "rebut"]),
  reasoning: text(900),
  citations: citationList(4),
  updated_position: text(500),
});
export type Review = z.infer<typeof reviewSchema>;

export const mapSchema = z.object({
  agreements: z.array(text(400)).max(6),
  disagreements: z.array(z.object({ point: text(400), positions: text(600) })).max(6),
  unresolved_assumptions: z.array(text(400)).max(6),
  missing_information: z.array(text(400)).max(6),
});
export type DisagreementMap = z.infer<typeof mapSchema>;

export const synthesisSchema = z.object({
  recommendation: text(1500),
  claims: z.array(claimSchema).min(1).max(10),
  what_would_change: z.array(text(400)).min(1).max(5),
  decision: z.object({ title: text(200), statement: text(3000) }),
});
export type Synthesis = z.infer<typeof synthesisSchema>;

// ── Stored turn content (council_turns.content) ──────────────────────────────

/**
 * Exactly what a call was given, by id. `peers` is always empty for step 2:
 * an assessment prompt is built from the frame and the evidence pack only. `nonce` + the
 * immutable evidence rows make the prompt reproducible; `prompt_sha256` lets anyone verify it.
 */
export type PromptInputs = {
  frame: true;
  evidence: EvidenceRef[];
  /** Step 3: anonymous labels A/B/C → peer turn ids. Steps 4–5: advisor roles → turn ids. */
  peers: { label: PeerLabel | TurnAdvisor; turn_id: string }[];
  prompt_version: string;
  prompt_sha256: string;
  nonce: string;
  model: string;
};

export type TurnContent =
  | { v: 1; status: "ok"; inputs: PromptInputs; output: Assessment | Review | DisagreementMap | Synthesis; usage?: { cached_in: number } }
  | { v: 1; status: "failed"; inputs: PromptInputs; failure: string }
  | { redacted: true };

export type TurnState = "ok" | "failed" | "redacted";

export function turnState(content: unknown): TurnState {
  if (content && typeof content === "object") {
    const c = content as Record<string, unknown>;
    if (c.redacted === true) return "redacted";
    if (c.status === "ok" && c.output && typeof c.output === "object") return "ok";
    if (!("status" in c) && legacyOutput(c) !== null) return "ok";
  }
  return "failed";
}

/**
 * The turn to show for one step (and advisor): a resumed step stores the failed call and then its
 * retry, so the successful one wins; otherwise the latest (turns arrive in creation order).
 */
export function shownTurn<T extends { content: unknown }>(turns: readonly T[]): T | undefined {
  return turns.find((t) => turnState(t.content) === "ok") ?? turns.at(-1);
}

// ── Pre-v1 turns (read-only) ──────────────────────────────────────────────────
// The synthetic demo account was seeded before turns carried {v, status, inputs}: the output was
// stored bare, with older key names. These are read for display only, validated against the same
// limits, and carry no prompt inputs; nothing new is ever written in this shape.
const legacyMap = z
  .object({
    agreements: z.array(text(400)).max(6),
    disagreements: z.array(text(400)).max(6),
    unresolved_assumptions: z.array(text(400)).max(6),
    missing: z.array(text(400)).max(6),
  })
  .strict()
  .transform((m): DisagreementMap => ({
    agreements: m.agreements,
    disagreements: m.disagreements.map((point) => ({ point, positions: "" })),
    unresolved_assumptions: m.unresolved_assumptions,
    missing_information: m.missing,
  }));
const legacySynthesis = z
  .object({ recommendation: text(1500), claims: z.array(claimSchema).min(1).max(10), what_would_change_this: text(400) })
  .strict()
  .transform((x) => ({ recommendation: x.recommendation, claims: x.claims, what_would_change: [x.what_would_change_this] }));
const legacyFrame = z.object({ frame: text(4000), evidence: snapshotSchema }).strict();

export type LegacyOutput = Assessment | DisagreementMap | Omit<Synthesis, "decision"> | z.infer<typeof legacyFrame>;

export function legacyOutput(content: unknown): LegacyOutput | null {
  for (const schema of [assessmentSchema.strict(), legacyMap, legacySynthesis, legacyFrame] as z.ZodType<LegacyOutput>[]) {
    const r = schema.safeParse(content);
    if (r.success) return r.data;
  }
  return null;
}
