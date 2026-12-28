"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getActionLocale } from "@/lib/i18n/get-dictionary";
import { getCurrentUser } from "./user";
import { reauthValidUntilFor } from "./reauth";
import { deletionConfirmed, REAUTH_FAILURE_WINDOW_MS, REAUTH_MAX_FAILURES, REAUTH_WINDOW_SECONDS } from "./reauth-policy";

export type ReauthState =
  | { ok: true; until: number }
  | { ok?: false; error: "invalid" | "credentials" | "rateLimited" | "unavailable" }
  | undefined;

// bcrypt (Supabase Auth) only uses the first 72 bytes; same bounds as sign-in.
const passwordSchema = z.string().min(8).max(72);

async function signedInOrRedirect() {
  const user = await getCurrentUser();
  if (!user) redirect(`/${await getActionLocale()}/sign-in`);
  return user;
}

/**
 * Re-authentication: verifies the current user's password with a fresh password sign-in on
 * this request's server client. Supabase issues a new session whose `amr` claim carries the sign-in
 * time; export and account deletion check that time server-side (lib/auth/reauth.ts). No secret or
 * extra cookie is involved. Failed attempts are bounded per user (5 per 15 minutes) through
 * `audit_log` rows of action `reauth_failed` (ids only), because every in-app attempt reaches Supabase
 * Auth from the server's address, where its per-IP limit cannot tell users apart.
 */
export async function reauthenticateAction(_prev: ReauthState, fd: FormData): Promise<ReauthState> {
  const parsed = passwordSchema.safeParse(fd.get("password"));
  if (!parsed.success) return { error: "invalid" };
  const user = await signedInOrRedirect();
  if (!user.email) return { error: "unavailable" };
  const db = await createClient();

  const since = new Date(Date.now() - REAUTH_FAILURE_WINDOW_MS).toISOString();
  const { count, error: countErr } = await db
    .from("audit_log")
    .select("id", { count: "exact", head: true })
    .eq("action", "reauth_failed")
    .gte("created_at", since);
  if (countErr) return { error: "unavailable" };
  if ((count ?? 0) >= REAUTH_MAX_FAILURES) return { error: "rateLimited" };

  const { data, error } = await db.auth.signInWithPassword({ email: user.email, password: parsed.data });
  if (error) {
    if (error.code === "invalid_credentials") {
      await db.from("audit_log").insert({ user_id: user.id, action: "reauth_failed", target_type: "auth" });
      return { error: "credentials" };
    }
    if (error.status === 429 || error.code === "over_request_rate_limit") return { error: "rateLimited" };
    return { error: "unavailable" };
  }
  if (data.user?.id !== user.id) {
    // Cannot happen with the email taken from the verified claims; never keep a foreign session.
    await db.auth.signOut({ scope: "local" });
    return { error: "unavailable" };
  }
  return { ok: true, until: Math.floor(Date.now() / 1000) + REAUTH_WINDOW_SECONDS };
}

export type DeleteAccountState = { error: "reauth" | "confirm" | "demo" | "storage" | "failed" } | undefined;

const STORAGE_BUCKET = "sources";
const MAX_PATHS = 10_000;

/** Storage paths of the caller's stored originals (RLS), paginated and capped. */
async function storedPaths(db: Awaited<ReturnType<typeof createClient>>): Promise<string[] | null> {
  const out: string[] = [];
  for (let from = 0; from < MAX_PATHS; from += 1000) {
    const { data, error } = await db.from("sources").select("storage_path").not("storage_path", "is", null).order("id").range(from, from + 999);
    if (error) return null;
    for (const r of data ?? []) if (r.storage_path) out.push(r.storage_path);
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function removeObjects(db: Awaited<ReturnType<typeof createClient>>, paths: string[]): Promise<boolean> {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db.storage.from(STORAGE_BUCKET).remove(paths.slice(i, i + 100));
    if (error) return false;
  }
  return true;
}

/**
 * Permanent account deletion. Order: fresh re-authentication → typed email confirmation →
 * stored files removed through the Storage API (while the session can still reach them) →
 * public.delete_account() removes every row and the auth user → session cookies cleared →
 * sign-in page with a confirmation. If the files cannot be removed, nothing else is deleted.
 */
export async function deleteAccountAction(_prev: DeleteAccountState, fd: FormData): Promise<DeleteAccountState> {
  const user = await signedInOrRedirect();
  const db = await createClient();
  const gate = await reauthValidUntilFor(db);
  // At least a minute of the window must remain: files are removed before the database call, and the
  // database re-checks freshness, so a confirmation expiring in between must not get that far.
  if (!gate || gate.userId !== user.id || gate.until === null || gate.until - Math.floor(Date.now() / 1000) < 60) return { error: "reauth" };
  if (!deletionConfirmed(fd.get("confirm"), user.email)) return { error: "confirm" };

  const { data: profile, error: pErr } = await db.from("profiles").select("is_demo").eq("user_id", user.id).maybeSingle();
  if (pErr) return { error: "failed" };
  if (profile?.is_demo) return { error: "demo" };

  const paths = await storedPaths(db);
  if (paths === null) return { error: "failed" };
  if (!(await removeObjects(db, paths))) return { error: "storage" };

  const { data, error } = await db.rpc("delete_account");
  if (error) {
    if (error.code === "42501" && /demo/.test(error.message)) return { error: "demo" };
    if (error.code === "42501" && /re-authentication/.test(error.message)) return { error: "reauth" };
    return { error: "failed" };
  }
  // A file uploaded between the listing and the deletion: best effort with the still-valid token.
  const late = (data?.storage_paths_to_remove ?? []).filter((p) => !paths.includes(p));
  if (late.length) await removeObjects(db, late).catch(() => false);

  // The auth user is gone: drop this browser's session (the server-side session rows were removed
  // with the user). Any cookie the client library could not clear is expired here.
  await db.auth.signOut({ scope: "local" }).catch(() => undefined);
  const jar = await cookies();
  for (const c of jar.getAll()) if (/^sb-.+-auth-token(\.\d+)?$/.test(c.name)) jar.delete(c.name);

  redirect(`/${await getActionLocale()}/sign-in?deleted=1`);
}
