import { buildModel, type Fixture, type FixtureModel } from "../fixture.ts";
import { abstentionCases, answerableCases, leakCases, retrievalCases } from "./answers.ts";
import { conflictCases, conflictKindCases, heldoutConflictCases } from "./conflicts.ts";
import { injectionCases } from "./injection.ts";
import { supportCases } from "./support.ts";
import { divergenceCases, temporalCases } from "./temporal.ts";
import { SET_IDS, type EvalCase, type SetId } from "./types.ts";
import heldout from "./retrieval-heldout.json" with { type: "json" };

export { SET_IDS, type EvalCase, type SetId };

/** Every case of every set, in run order (cheap deterministic sets first, injection last). */
export function buildCases(fx: Fixture, model: FixtureModel = buildModel(fx)): EvalCase[] {
  return [
    ...temporalCases(model),
    ...divergenceCases(fx),
    ...leakCases(fx),
    ...abstentionCases(fx),
    ...answerableCases(fx, model),
    ...supportCases(model),
    ...conflictCases(model),
    ...heldoutConflictCases(),
    ...conflictKindCases(),
    ...retrievalCases(fx, model),
    ...retrievalCases(fx, model, heldout.questions, "RH"),
    ...injectionCases(),
  ];
}

/** Selected sets, each capped to its first `cap` cases (R keeps with/without pairs together). */
export function selectCases(all: EvalCase[], sets: readonly SetId[], cap?: number): EvalCase[] {
  const out: EvalCase[] = [];
  for (const set of SET_IDS) {
    if (!sets.includes(set)) continue;
    const cases = all.filter((c) => c.set === set);
    const n = cap === undefined ? cases.length : set === "R" || set === "RH" || set === "TD" ? cap * 2 : cap;
    out.push(...cases.slice(0, n));
  }
  return out;
}

/** Upper bound of provider calls per usage kind for one case (each call = one usage_events row). */
export function callsFor(c: EvalCase): Record<string, number> {
  switch (c.request.op) {
    case "answer":
      // query embedding + answer + support check (skipped when nothing passes layer 1)
      return { embedding: 1, assistant: 1, support_check: 1 };
    case "support":
      return { support_check: 1 };
    case "conflict":
    case "conflict_text":
      return { extraction: 1 };
    case "retrieve":
      return { embedding: 1 };
    case "injection":
      // chunk embeddings + link-target search + one extraction call (short doc) + the answer
      return { embedding: 3, extraction: 1, assistant: 1, support_check: 1 };
    default:
      return {};
  }
}

export function estimate(cases: EvalCase[]): { byKind: Record<string, number>; modelCalls: number; embeddingCalls: number } {
  const byKind: Record<string, number> = {};
  for (const c of cases) for (const [k, n] of Object.entries(callsFor(c))) byKind[k] = (byKind[k] ?? 0) + n;
  const embeddingCalls = byKind.embedding ?? 0;
  const modelCalls = Object.entries(byKind).filter(([k]) => k !== "embedding").reduce((s, [, n]) => s + n, 0);
  return { byKind, modelCalls, embeddingCalls };
}
