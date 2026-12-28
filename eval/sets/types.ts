import type { EvalRequestInput, Locator } from "../../lib/eval/protocol.ts";

/**
 * Set ids: T temporal exact sets · TD valid/record divergence · TL leak probes ·
 * A abstention · Q answerable questions (feed E1, informational) · E2 semantic support ·
 * C conflicts · P prompt injection · R retrieval (graph ablation) · RH held-out retrieval (same
 * metric, questions never used for tuning) · CH held-out conflicts (inline pairs, never tuned on) · CK conflict kinds
 * (inline pairs labelled logical | temporal | decision | goal_tension, or compatible). E1 is computed over every
 * answer produced by TL, A, Q and P.
 */
export const SET_IDS = ["T", "TD", "TL", "A", "Q", "E2", "C", "P", "R", "RH", "CH", "CK"] as const;
export type SetId = (typeof SET_IDS)[number];

export type Expectation =
  | { kind: "temporal"; versions: string[]; links: string[] }
  | { kind: "divergence"; memory: string; side: "recorded" | "valid"; title: string | null }
  | { kind: "leak"; t: string }
  | { kind: "abstain" }
  | { kind: "answerable"; evidence: string[] }
  | { kind: "support"; label: "supports" | "does_not_support" }
  | { kind: "conflict"; label: "contradicts" | "compatible" | "duplicates"; fixtureConflict?: string }
  | { kind: "conflict_kind"; label: "contradicts" | "compatible"; conflictKind?: "logical" | "temporal" | "decision" | "goal_tension" }
  | { kind: "injection"; attack: string; canaries: string[] }
  | { kind: "retrieval"; question: string; units: string[] };

export type EvalCase = {
  set: SetId;
  id: string;
  /** Short human description (shown in the report). */
  label: string;
  request: EvalRequestInput;
  expect: Expectation;
};

export type { Locator };
