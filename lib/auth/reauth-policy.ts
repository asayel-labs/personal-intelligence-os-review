// Re-authentication freshness. Pure logic, no I/O: the server reads the `amr` claim of the
// signature-verified access token (getClaims) and asks whether a password sign-in happened recently.
// Supabase Auth stamps `amr: [{ method: "password", timestamp }]` when the session is created by a
// password sign-in, and keeps that timestamp when the token is refreshed — so a refreshed token
// (new `iat`) never looks freshly authenticated, and no extra secret or cookie is needed.

/** How long a password confirmation unlocks sensitive operations. */
export const REAUTH_WINDOW_SECONDS = 5 * 60;
/** Failed confirmations allowed per user within REAUTH_FAILURE_WINDOW_MS before refusing. */
export const REAUTH_MAX_FAILURES = 5;
export const REAUTH_FAILURE_WINDOW_MS = 15 * 60 * 1000;
/** Tolerated clock difference between Supabase Auth and this server. */
const CLOCK_SKEW_SECONDS = 60;

/** Unix seconds of the most recent password authentication in an `amr` claim, or null. */
export function lastPasswordAuthAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    // The RFC 8176 string form ("password") carries no time, so it can never prove freshness.
    if (typeof entry !== "object" || entry === null) continue;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if (method !== "password" || typeof timestamp !== "number" || !Number.isFinite(timestamp)) continue;
    if (latest === null || timestamp > latest) latest = timestamp;
  }
  return latest;
}

/**
 * Unix seconds until which the password confirmation is valid, or null when it is not fresh:
 * no password entry, older than the window, or implausibly in the future.
 */
export function reauthValidUntil(amr: unknown, nowSeconds: number, windowSeconds = REAUTH_WINDOW_SECONDS): number | null {
  const at = lastPasswordAuthAt(amr);
  if (at === null || !Number.isFinite(nowSeconds)) return null;
  if (at > nowSeconds + CLOCK_SKEW_SECONDS) return null;
  const until = at + windowSeconds;
  return until > nowSeconds ? until : null;
}

/** The typed confirmation for account deletion: the account's email, compared case-insensitively. */
export function deletionConfirmed(typed: unknown, accountEmail: string | null): boolean {
  if (typeof typed !== "string" || !accountEmail) return false;
  const a = typed.trim().toLowerCase();
  return a.length > 0 && a === accountEmail.trim().toLowerCase();
}
