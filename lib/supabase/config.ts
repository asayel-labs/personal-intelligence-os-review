// Public Supabase configuration (safe in browser bundles: RLS protects the data).
// Secrets never live here — server code reads them from process.env.
export function supabaseConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  }
  return { url, key };
}

/**
 * Session cookie flags. No browser-side Supabase client exists (all data access is server-side), so
 * the tokens never need to be readable by JavaScript: httpOnly limits the blast radius of any XSS.
 * Secure is honoured on https and on localhost (a secure context).
 */
export const AUTH_COOKIE = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/" };
