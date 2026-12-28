import type { AsOf } from "./schemas";

/**
 * One URL convention for time travel across Brain, Evolution, Search and the Assistant:
 *   ?mode=recorded&at=YYYY-MM-DD → "what I knew/believed on that day"   → knowledge_at(sys=t, valid=t)
 *   ?mode=valid&at=YYYY-MM-DD    → "what was true then, as I know it now" → knowledge_at(sys=now, valid=t)
 * No `at` (or an invalid one) means "now". The two axes are never conflated.
 * `t` is the END of the chosen UTC day, so everything recorded during that day is included.
 */
export type TimeMode = "recorded" | "valid";
export type TimeTravel = { mode: TimeMode; at: string | null; asOf: AsOf };

export function parseTimeTravel(params: { mode?: string | string[]; at?: string | string[] }): TimeTravel {
  const mode: TimeMode = params.mode === "valid" ? "valid" : "recorded";
  const raw = typeof params.at === "string" ? params.at : undefined;
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { mode, at: null, asOf: {} };
  const start = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== raw) return { mode, at: null, asOf: {} };
  const t = new Date(start.getTime() + 86_400_000 - 1).toISOString();
  return { mode, at: raw, asOf: mode === "recorded" ? { sys: t, valid: t } : { valid: t } };
}

export function timeTravelQuery(tt: { mode: TimeMode; at: string | null }): string {
  if (!tt.at) return "";
  return `?mode=${tt.mode}&at=${tt.at}`;
}
