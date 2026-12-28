// AI run mode. Shared by server and client display code; no secrets here.
//
// "free" is the default: no paid call of any kind (models or embeddings), no automatic fallback to a
// paid provider, no background AI. Everything that does not need AI keeps working (knowledge,
// history, keyword search, graph, exports). Paid AI is opt-in per deployment, never per request:
// a server env var set by the owner (PIOS_AI_MODE=openai) plus the provider key.
import { invalidLimits } from "./budget.ts";

export type AiMode = "free" | "openai";

export function aiMode(env: Record<string, string | undefined> = process.env): AiMode {
  return env.PIOS_AI_MODE === "openai" ? "openai" : "free";
}

/**
 * Accounts allowed to spend on paid AI: `PIOS_AI_USERS`, comma-separated account ids.
 * Spend limits are per account (usage_events under RLS), so on a public deployment anyone who signs
 * up would get their own allowance on the owner's key. Production therefore requires the list and
 * fails closed without it; elsewhere an empty list keeps the earlier behaviour (Preview is protected).
 */
export function aiUsers(env: Record<string, string | undefined> = process.env): Set<string> {
  return new Set((env.PIOS_AI_USERS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[0-9a-f-]{36}$/.test(s)));
}

/**
 * True only when the owner opted into paid AI and the key is present, and — when an account is
 * given — that account may spend. Every paid call checks this with its account at the network
 * boundary; callers without an account (display only) get the deployment-level answer.
 */
export function paidAiAllowed(env: Record<string, string | undefined> = process.env, userId?: string): boolean {
  if (aiMode(env) !== "openai" || !env.OPENAI_API_KEY) return false;
  if (invalidLimits(env).length) return false; // an unreadable spend limit means no spending
  const users = aiUsers(env);
  if (users.size === 0) return env.VERCEL_ENV !== "production";
  return userId === undefined || users.has(userId.toLowerCase());
}
