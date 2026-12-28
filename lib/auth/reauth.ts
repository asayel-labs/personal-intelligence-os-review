import "server-only";
import type { ServerClient } from "@/lib/supabase/server";
import { reauthValidUntil } from "./reauth-policy";

/**
 * Server-side gate for sensitive operations (full export, account deletion): the signed-in user
 * must have confirmed their password within the last five minutes. Reads the claims of the
 * verified access token — never a client-supplied value. Returns the expiry (Unix seconds) or null.
 */
export async function reauthValidUntilFor(db: ServerClient): Promise<{ userId: string; until: number | null } | null> {
  const { data, error } = await db.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  return { userId: data.claims.sub, until: reauthValidUntil(data.claims.amr, Math.floor(Date.now() / 1000)) };
}
