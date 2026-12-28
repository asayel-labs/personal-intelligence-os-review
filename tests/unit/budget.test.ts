import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LIMITS, DEMO_MONTHLY_USD, PRICES_USD_PER_M, boundCostUsd, invalidLimits, callCostUsd, checkSpend, estimateCallTokens, monthStartUtc, projectMonth, spendLimits, spendOf, summarize,
  DEFAULT_DAILY_TOKEN_BUDGET, type Spend,
} from "../../lib/ai/budget.ts";
import { paidAiAllowed } from "../../lib/ai/mode.ts";

test("limits: env overrides within sane bounds; unset or empty keeps the default", () => {
  assert.deepEqual(spendLimits({}), DEFAULT_LIMITS);
  assert.equal(DEFAULT_LIMITS.dailyTokens, DEFAULT_DAILY_TOKEN_BUDGET);
  const l = spendLimits({ AI_DAILY_TOKEN_BUDGET: "250000", AI_MONTHLY_TOKEN_BUDGET: "2000000", AI_DAILY_COST_LIMIT_USD: "0.5", AI_MONTHLY_COST_LIMIT_USD: "5", AI_MAX_CALL_COST_USD: "0.1" });
  assert.deepEqual(l, { dailyTokens: 250_000, monthlyTokens: 2_000_000, dailyUsd: 0.5, monthlyUsd: 5, callUsd: 0.1 });
  assert.equal(spendLimits({ AI_MONTHLY_COST_LIMIT_USD: " " }).monthlyUsd, DEFAULT_LIMITS.monthlyUsd, "empty is unset, not 0");
  assert.deepEqual(invalidLimits({ AI_MONTHLY_COST_LIMIT_USD: "", AI_DAILY_COST_LIMIT_USD: " 1.1 " }), []);
});

test("limits: any invalid value turns every paid call off; it never falls back to a higher default", () => {
  const on = { PIOS_AI_MODE: "openai", OPENAI_API_KEY: "k" };
  assert.equal(paidAiAllowed(on), true);
  assert.equal(paidAiAllowed({ ...on, AI_DAILY_COST_LIMIT_USD: "0.5" }), true);
  const zero: Spend = { dayTokens: 0, monthTokens: 0, dayUsd: 0, monthUsd: 0 };
  const smallest = { model: "text-embedding-3-small", tokensIn: 1, tokensOut: 0 };
  for (const name of ["AI_DAILY_COST_LIMIT_USD", "AI_MONTHLY_COST_LIMIT_USD", "AI_MAX_CALL_COST_USD", "AI_DAILY_TOKEN_BUDGET", "AI_MONTHLY_TOKEN_BUDGET"]) {
    for (const bad of ["abc", "0", "-1", "1,5", "$1", "1.5 USD", "0.0001", "Infinity", "NaN", "1e3", "0x10", "99999999999999", "١"]) {
      const env = { [name]: bad };
      assert.deepEqual(invalidLimits(env), [name], `${name}=${bad}`);
      assert.equal(paidAiAllowed({ ...on, ...env }), false, `${name}=${bad}: no paid call`);
      // Second guard: even past the switch, the limit itself refuses the cheapest possible call.
      assert.equal(checkSpend(zero, smallest, spendLimits(env)).ok, false, `${name}=${bad}: refused by the limit`);
    }
  }
});

test("prices: list price per 1M tokens; unknown models are null for display and dearest-rate for limits", () => {
  assert.equal(callCostUsd("gpt-5.4", 1_000_000, 1_000_000), 17.5);
  assert.equal(callCostUsd("gpt-5.4-mini", 1_000_000, 0), 0.75);
  assert.equal(callCostUsd("gpt-5.4-nano", 0, 1_000_000), 1.25);
  assert.equal(callCostUsd("text-embedding-3-small", 1_000_000, 0), 0.02);
  assert.equal(callCostUsd("some-other-model", 10, 10), null);
  assert.equal(callCostUsd(null, 10, 10), null);
  assert.equal(boundCostUsd("some-other-model", 1_000_000, 1_000_000), 17.5, "fails closed at the dearest listed rate");
  for (const p of Object.values(PRICES_USD_PER_M)) assert.ok(p.input > 0 && p.output >= 0 && p.output <= 15 && p.input <= 2.5);
});

const NOW = Date.UTC(2026, 11, 15, 12); // 15 Dec 2026, 12:00 UTC
const iso = (ms: number) => new Date(ms).toISOString();
const row = (ms: number, model: string, tin: number, tout: number) => ({ kind: "assistant", model, tokens_in: tin, tokens_out: tout, created_at: iso(ms) });

test("spend: rolling 24 h and calendar month (UTC) are separate windows", () => {
  assert.equal(monthStartUtc(NOW).toISOString(), "2026-12-01T00:00:00.000Z");
  const rows = [
    row(NOW - 3_600_000, "gpt-5.4", 1000, 1000), // today and this month
    row(NOW - 3 * 86_400_000, "gpt-5.4-mini", 2000, 0), // this month only
    row(Date.UTC(2026, 10, 30, 23), "gpt-5.4", 5000, 5000), // last month: in neither window
  ];
  const s = spendOf(rows, NOW);
  assert.equal(s.dayTokens, 2000);
  assert.equal(s.monthTokens, 4000);
  assert.ok(Math.abs(s.dayUsd - 0.0175) < 1e-12);
  assert.ok(Math.abs(s.monthUsd - (0.0175 + 0.0015)) < 1e-12);
  // On the 1st, the 24 h window reaches into the previous month; the month window does not.
  const first = Date.UTC(2026, 11, 1, 6);
  const s1 = spendOf([row(Date.UTC(2026, 10, 30, 20), "gpt-5.4-nano", 100, 100)], first);
  assert.equal(s1.dayTokens, 200);
  assert.equal(s1.monthTokens, 0);
});

test("checkSpend: refused before the call when the call itself or spend + call would cross any limit", () => {
  const zero: Spend = { dayTokens: 0, monthTokens: 0, dayUsd: 0, monthUsd: 0 };
  const L = { dailyTokens: 100_000, monthlyTokens: 1_000_000, dailyUsd: 1, monthlyUsd: 10, callUsd: 0.3 };
  const small = { model: "gpt-5.4-mini", tokensIn: 1000, tokensOut: 1000 };
  assert.deepEqual(checkSpend(zero, small, L), { ok: true });
  // gpt-5.4 with 10k input + 20k output allowance: 0.025 + 0.3 = 0.325 > 0.3 per call
  assert.deepEqual(checkSpend(zero, { model: "gpt-5.4", tokensIn: 10_000, tokensOut: 20_000 }, L), { ok: false, reason: "call_cost" });
  assert.deepEqual(checkSpend({ ...zero, dayTokens: 99_000 }, small, L), { ok: false, reason: "daily_tokens" });
  assert.deepEqual(checkSpend({ ...zero, monthTokens: 999_000 }, small, L), { ok: false, reason: "monthly_tokens" });
  assert.deepEqual(checkSpend({ ...zero, dayUsd: 0.999 }, small, L), { ok: false, reason: "daily_cost" });
  assert.deepEqual(checkSpend({ ...zero, monthUsd: 9.999 }, small, L), { ok: false, reason: "monthly_cost" });
  // Exactly at the limit is allowed; one more is not.
  const exact = { model: "text-embedding-3-small", tokensIn: 50_000, tokensOut: 0 }; // $0.001
  assert.deepEqual(checkSpend({ ...zero, dayUsd: 0.999 }, exact, L), { ok: true });
  // An unknown model is priced at the dearest listed rate, so it cannot slip under the limits.
  assert.deepEqual(checkSpend(zero, { model: "unknown", tokensIn: 0, tokensOut: 20_001 }, L), { ok: false, reason: "call_cost" });
});

test("projectMonth: linear month-end estimate; the first day counts as a full day", () => {
  assert.ok(Math.abs(projectMonth(1, Date.UTC(2026, 11, 16, 12)) - 2) < 0.05, "mid-December ≈ ×2");
  assert.equal(projectMonth(0, NOW), 0);
  assert.ok(projectMonth(1, Date.UTC(2026, 11, 1, 0, 1)) <= 31.0001, "no blow-up in the first minutes");
});

test("estimate is conservative: ~2 chars per token plus the full output allowance", () => {
  assert.equal(estimateCallTokens(4000, 1000), 3000);
  assert.equal(estimateCallTokens(-5, 10), 10);
});

test("summary groups by kind and model, totals tokens, sorts by spend", () => {
  const s = summarize([
    { kind: "assistant", model: "gpt-5.4", tokens_in: 1000, tokens_out: 200, created_at: "2026-12-01T10:00:00Z" },
    { kind: "assistant", model: "gpt-5.4", tokens_in: 500, tokens_out: 100, created_at: "2026-12-01T11:00:00Z" },
    { kind: "embedding", model: "text-embedding-3-small", tokens_in: 50, tokens_out: 0, created_at: "2026-12-01T11:00:00Z" },
  ]);
  assert.equal(s.calls, 3);
  assert.equal(s.tokensIn, 1550);
  assert.equal(s.byKind[0].kind, "assistant");
  assert.equal(s.byKind[0].calls, 2);
});

test("a demo account's month is capped, and never raises a lower or unreadable limit", () => {
  const cap = (env: Record<string, string>) => spendLimits(env, true).monthlyUsd;
  assert.equal(DEMO_MONTHLY_USD, 5);
  assert.deepEqual(spendLimits({}, true), { ...DEFAULT_LIMITS, monthlyUsd: 5 });
  assert.equal(cap({ AI_MONTHLY_COST_LIMIT_USD: "2" }), 2);
  assert.equal(cap({ AI_MONTHLY_COST_LIMIT_USD: "1,5" }), 0);
  assert.equal(spendLimits({}).monthlyUsd, 20, "other accounts keep the general limit");
  const spent = { dayTokens: 0, monthTokens: 0, dayUsd: 0, monthUsd: 4.999 };
  assert.deepEqual(checkSpend(spent, { model: "gpt-5.4", tokensIn: 1000, tokensOut: 1000 }, spendLimits({}, true)), { ok: false, reason: "monthly_cost" });
});
