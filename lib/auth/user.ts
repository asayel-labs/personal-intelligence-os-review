import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getActionLocale, getLocale } from "@/lib/i18n/get-dictionary";

export type CurrentUser = { id: string; email: string | null };

/**
 * Data Access Layer entry point: verifies the session JWT (signature + expiry via getClaims)
 * and returns a narrow user. Returns null when signed out.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  const email = typeof data.claims.email === "string" ? data.claims.email : null;
  return { id: data.claims.sub, email };
}

/** Same as getCurrentUser, but redirects to sign-in when there is no verified session. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) {
    // Root params exist in routes but not in Server Actions.
    const locale = await getLocale().catch(() => getActionLocale());
    redirect(`/${locale}/sign-in`);
  }
  return user;
}
