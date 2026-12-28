// Usage budgets (pure). Ceilings per user, all enforced before every AI call (embeddings included):
//  - calls per hour per kind (HOURLY_LIMITS, lib/ai/config.ts);
//  - tokens (in + out, all kinds): rolling 24 h and calendar month (UTC);
//  - cost at list price: per call, rolling 24 h and calendar month.
// Session-level ceilings (Council token_budget, Dream run caps) apply on top of these.
export const DEFAULT_DAILY_TOKEN_BUDGET = 600_000;

/** Conservative upper bound for one call: ~2 characters per token for mixed Arabic/English input. */
export function estimateCallTokens(promptChars: number, maxOutputTokens: number): number {
  return Math.ceil(Math.max(0, promptChars) / 2) + Math.max(0, maxOutputTokens);
}

// ── Prices and spend limits ──────────────────────────────────────────
// List prices in USD per 1M tokens, standard tier, read 2026-12-03 from OpenAI's model pages
// (developers.openai.com/api/docs/models/<model>, openai.com/api/pricing). Costs computed here are
// measured tokens × list price: an approximation of the bill, never the bill itself (the OpenAI
// invoice is authoritative). usage_events does not store cached input tokens, so every input
// token is priced at the full rate — the result can only overstate, never understate.
export const PRICES_AS_OF = "2026-12-03";
export const PRICES_USD_PER_M: Record<string, { input: number; cachedInput?: number; output: number }> = {
  "gpt-5.4": { input: 2.5, cachedInput: 0.25, output: 15 },
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
  "gpt-5.4-nano": { input: 0.2, cachedInput: 0.02, output: 1.25 },
  "text-embedding-3-small": { input: 0.02, output: 0 },
};
/** Used for limit checks only when a model has no listed price (e.g. an env override): the dearest listed rate. */
const FALLBACK_PRICE = { input: 2.5, output: 15 };

export function knownPrice(model: string | null | undefined) {
  return model ? (PRICES_USD_PER_M[model] ?? null) : null;
}

/** USD at list price; `null` when the model has no listed price. */
export function callCostUsd(model: string | null | undefined, tokensIn: number, tokensOut: number): number | null {
  const p = knownPrice(model);
  return p ? (Math.max(0, tokensIn) * p.input + Math.max(0, tokensOut) * p.output) / 1_000_000 : null;
}

/** Like callCostUsd, but never null: unknown models are priced at the dearest listed rate (fail closed). */
export function boundCostUsd(model: string | null | undefined, tokensIn: number, tokensOut: number): number {
  const p = knownPrice(model) ?? FALLBACK_PRICE;
  return (Math.max(0, tokensIn) * p.input + Math.max(0, tokensOut) * p.output) / 1_000_000;
}

export type SpendLimits = { dailyTokens: number; monthlyTokens: number; dailyUsd: number; monthlyUsd: number; callUsd: number };
type Env = Record<string, string | undefined>;

export const DEFAULT_LIMITS: SpendLimits = { dailyTokens: DEFAULT_DAILY_TOKEN_BUDGET, monthlyTokens: 6_000_000, dailyUsd: 2, monthlyUsd: 20, callUsd: 0.3 };

/** A demo account is shared with guests, so its month is capped here whatever the general limit is. */
export const DEMO_MONTHLY_USD = 5;

const LIMIT_VARS: { key: keyof SpendLimits; name: string; min: number; max: number }[] = [
  { key: "dailyTokens", name: "AI_DAILY_TOKEN_BUDGET", min: 10_000, max: 50_000_000 },
  { key: "monthlyTokens", name: "AI_MONTHLY_TOKEN_BUDGET", min: 10_000, max: 1_000_000_000 },
  { key: "dailyUsd", name: "AI_DAILY_COST_LIMIT_USD", min: 0.01, max: 1000 },
  { key: "monthlyUsd", name: "AI_MONTHLY_COST_LIMIT_USD", min: 0.01, max: 10_000 },
  { key: "callUsd", name: "AI_MAX_CALL_COST_USD", min: 0.001, max: 100 },
];

/** The default when unset or empty, the value when it is a plain number in range, `null` when invalid. */
function readLimit(env: Env, v: (typeof LIMIT_VARS)[number]): number | null {
  const raw = env[v.name]?.trim();
  if (!raw) return DEFAULT_LIMITS[v.key];
  const n = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
  return n >= v.min && n <= v.max ? n : null;
}

/**
 * Names of the limits that were set to something unusable ("1,5", "$1", "0", out of range). Any one of
 * them turns paid AI off (`paidAiAllowed`): whoever set it meant some limit we cannot read, so no call
 * is made, rather than falling back to a default that may be higher.
 */
export function invalidLimits(env: Env): string[] {
  return LIMIT_VARS.filter((v) => readLimit(env, v) === null).map((v) => v.name);
}

/** Limits from server env. Unset keeps the default; an invalid value is 0, which refuses every paid call. A demo account's month can only be lower. */
export function spendLimits(env: Env, demo = false): SpendLimits {
  const read = Object.fromEntries(LIMIT_VARS.map((v) => [v.key, readLimit(env, v) ?? 0])) as SpendLimits;
  if (demo) read.monthlyUsd = Math.min(read.monthlyUsd, DEMO_MONTHLY_USD);
  return { ...read, dailyTokens: Math.floor(read.dailyTokens), monthlyTokens: Math.floor(read.monthlyTokens) };
}

/** Start of the calendar month (UTC) — the period an OpenAI invoice covers. */
export function monthStartUtc(nowMs: number): Date {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export type Spend = { dayTokens: number; monthTokens: number; dayUsd: number; monthUsd: number };

/** Spend over rolling 24 h and the calendar month to date, priced with boundCostUsd (fail closed). */
export function spendOf(rows: UsageRow[], nowMs: number): Spend {
  const dayStart = nowMs - 86_400_000;
  const monthStart = monthStartUtc(nowMs).getTime();
  const out: Spend = { dayTokens: 0, monthTokens: 0, dayUsd: 0, monthUsd: 0 };
  for (const r of rows) {
    const t = Date.parse(r.created_at);
    const tokens = r.tokens_in + r.tokens_out;
    const usd = boundCostUsd(r.model, r.tokens_in, r.tokens_out);
    if (t >= dayStart) { out.dayTokens += tokens; out.dayUsd += usd; }
    if (t >= monthStart) { out.monthTokens += tokens; out.monthUsd += usd; }
  }
  return out;
}

export type CallEstimate = { model: string; tokensIn: number; tokensOut: number };
export type LimitReason = "call_cost" | "daily_tokens" | "monthly_tokens" | "daily_cost" | "monthly_cost";
export type BudgetCheck = { ok: true } | { ok: false; reason: LimitReason };

/** The call is refused when its own upper-bound cost, or spend plus it, would cross any limit. */
export function checkSpend(spent: Spend, est: CallEstimate, limits: SpendLimits): BudgetCheck {
  const tokens = est.tokensIn + est.tokensOut;
  const usd = boundCostUsd(est.model, est.tokensIn, est.tokensOut);
  if (usd > limits.callUsd) return { ok: false, reason: "call_cost" };
  if (spent.dayTokens + tokens > limits.dailyTokens) return { ok: false, reason: "daily_tokens" };
  if (spent.monthTokens + tokens > limits.monthlyTokens) return { ok: false, reason: "monthly_tokens" };
  if (spent.dayUsd + usd > limits.dailyUsd) return { ok: false, reason: "daily_cost" };
  if (spent.monthUsd + usd > limits.monthlyUsd) return { ok: false, reason: "monthly_cost" };
  return { ok: true };
}

/** Month-end projection from the month to date (linear); labelled as an estimate wherever shown. */
export function projectMonth(monthUsd: number, nowMs: number): number {
  const start = monthStartUtc(nowMs);
  const end = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1);
  const elapsed = Math.max(nowMs - start.getTime(), 86_400_000);
  return (monthUsd * (end - start.getTime())) / elapsed;
}

export type UsageRow = { kind: string; model: string | null; tokens_in: number; tokens_out: number; created_at: string };
export type UsageSummary = {
  calls: number;
  tokensIn: number;
  tokensOut: number;
  byKind: { kind: string; model: string; calls: number; tokensIn: number; tokensOut: number }[];
};

export function summarize(rows: UsageRow[]): UsageSummary {
  const map = new Map<string, { kind: string; model: string; calls: number; tokensIn: number; tokensOut: number }>();
  let tokensIn = 0;
  let tokensOut = 0;
  for (const r of rows) {
    const key = `${r.kind}\u0000${r.model ?? ""}`;
    const cur = map.get(key) ?? { kind: r.kind, model: r.model ?? "", calls: 0, tokensIn: 0, tokensOut: 0 };
    cur.calls++;
    cur.tokensIn += r.tokens_in;
    cur.tokensOut += r.tokens_out;
    map.set(key, cur);
    tokensIn += r.tokens_in;
    tokensOut += r.tokens_out;
  }
  const byKind = [...map.values()].sort((a, b) => b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut) || a.kind.localeCompare(b.kind));
  return { calls: rows.length, tokensIn, tokensOut, byKind };
}
