import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";
import type { ActionState } from "@/lib/memory/actions";

export type MemoryDict = DictionaryShape["memory"];
export type EvolutionDict = DictionaryShape["evolution"];

/** Localized message for a failed action (raw database messages are never shown). */
export function actionError(state: ActionState, errors: MemoryDict["errors"]): string | undefined {
  if (!state?.error) return undefined;
  return errors[state.error];
}

/** Localized per-field message: the zod message itself is English and internal. */
export function fieldError(state: ActionState, field: string, L: MemoryDict): string | undefined {
  const raw = state?.fields?.[field];
  if (!raw) return undefined;
  if (field === "validTo" && /after/.test(raw)) return L.fieldErrors.period;
  return L.fieldErrors.generic;
}
