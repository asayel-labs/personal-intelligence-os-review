import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseConfig } from "@/lib/supabase/config";
import type { Database } from "@/lib/supabase/types";

/**
 * The database as an outside tool sees it: no session, no service key. The only things this client can do
 * are the few functions granted to anon, and each of them starts by checking a token's hash.
 */
export function outside() {
  const { url, key } = supabaseConfig();
  return createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}
