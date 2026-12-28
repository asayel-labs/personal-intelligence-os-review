import "server-only";
import type { ServerClient } from "@/lib/supabase/server";
import { HOURLY_LIMITS, type UsageKind } from "./config";
import { AiError } from "./errors";
import { callCostUsd, checkSpend, invalidLimits, monthStartUtc, projectMonth, spendLimits, spendOf, summarize, PRICES_AS_OF, type CallEstimate, type UsageRow } from "./budget";

const DAY_MS = 86_400_000;

const PAGE = 1000; // PostgREST max_rows: a single read never returns more than this
const MAX_PAGES = 50;

/** Every usage row since `since`, read page by page (a single read is capped at max_rows). */
async function usageRows(db: ServerClient, since: string): Promise<UsageRow[]> {
  const rows: UsageRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await db
      .from("usage_events")
      .select("kind, model, tokens_in, tokens_out, created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new AiError("upstream", "usage read failed");
    rows.push(...((data ?? []) as UsageRow[]));
    if (!data || data.length < PAGE) return rows;
  }
  // More rows than we are willing to page through: fail closed rather than undercount.
  throw new AiError("rate_limited", "usage too high to verify");
}

/** Rows the spend checks need: since the earlier of 24 h ago and the start of the calendar month. */
async function spendRows(db: ServerClient, nowMs: number): Promise<UsageRow[]> {
  const since = Math.min(nowMs - DAY_MS, monthStartUtc(nowMs).getTime());
  return usageRows(db, new Date(since).toISOString());
}

/** The signed-in account's limits. If we cannot tell whether it is a demo account, no call is made. */
async function accountLimits(db: ServerClient) {
  const { data, error } = await db.from("profiles").select("is_demo").maybeSingle();
  if (error || !data) throw new AiError("upstream", "account read failed");
  return spendLimits(process.env, data.is_demo);
}

/**
 * Refuse the call before it is made when any ceiling would be crossed: calls per hour for this
 * kind; this call's upper-bound cost; tokens or list-price cost over 24 h or the calendar month,
 * counting this call's conservative estimate. Fails closed: if usage cannot be read, no call.
 */
export async function assertWithinLimit(db: ServerClient, kind: UsageKind, cost = 1, est?: CallEstimate) {
  const invalid = invalidLimits(process.env);
  if (invalid.length) throw new AiError("unavailable", `invalid spend limit: ${invalid.join(", ")}`);
  const now = Date.now();
  const since = new Date(now - 3_600_000).toISOString();
  const { count, error } = await db
    .from("usage_events")
    .select("id", { count: "exact", head: true })
    .eq("kind", kind)
    .gte("created_at", since);
  if (error) throw new AiError("upstream", "usage check failed");
  if ((count ?? 0) + cost > HOURLY_LIMITS[kind]) throw new AiError("rate_limited", `hourly limit reached for ${kind}`);
  if (est) {
    const [rows, limits] = await Promise.all([spendRows(db, now), accountLimits(db)]);
    const verdict = checkSpend(spendOf(rows, now), est, limits);
    if (!verdict.ok) throw new AiError("rate_limited", `spend limit reached (${verdict.reason})`);
  }
}

export async function logUsage(
  db: ServerClient,
  userId: string,
  e: { kind: UsageKind; model: string; tokensIn: number; tokensOut: number; latencyMs: number },
) {
  // Ids and counts only — never prompt or output text.
  const { error } = await db.from("usage_events").insert({
    user_id: userId,
    kind: e.kind,
    model: e.model,
    tokens_in: Math.max(0, Math.round(e.tokensIn)),
    tokens_out: Math.max(0, Math.round(e.tokensOut)),
    latency_ms: Math.max(0, Math.round(e.latencyMs)),
  });
  if (error) console.error("usage log failed", error.code);
}

/**
 * Usage for Settings: last 24 h and the calendar month to date (counts only), the limits in force,
 * and cost at list price computed from measured tokens (an approximation; the invoice is
 * authoritative), plus a clearly separate month-end projection.
 */
export async function usageOverview(db: ServerClient) {
  const now = Date.now();
  const [rows, limits] = await Promise.all([spendRows(db, now), accountLimits(db)]);
  const dayStart = new Date(now - DAY_MS).toISOString();
  const monthStart = monthStartUtc(now).toISOString();
  const month = rows.filter((r) => r.created_at >= monthStart);
  const priced = (list: UsageRow[]) => {
    let usd = 0;
    let unpriced = 0;
    for (const r of list) {
      const c = callCostUsd(r.model, r.tokens_in, r.tokens_out);
      if (c === null) unpriced++;
      else usd += c;
    }
    return { usd, unpriced };
  };
  const monthCost = priced(month);
  return {
    day: summarize(rows.filter((r) => r.created_at >= dayStart)),
    month: summarize(month),
    spent: spendOf(rows, now),
    cost: { day: priced(rows.filter((r) => r.created_at >= dayStart)), month: monthCost, projectedMonth: projectMonth(monthCost.usd, now), pricesAsOf: PRICES_AS_OF },
    limits,
    invalidLimits: invalidLimits(process.env),
    hourlyLimits: HOURLY_LIMITS,
  };
}
