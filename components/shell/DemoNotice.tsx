import { getCurrentUser } from "@/lib/auth/user";
import { signOut } from "@/lib/auth/actions";
import { createClient } from "@/lib/supabase/server";

/**
 * The isolated demo account is labelled on every screen: everything it shows is
 * synthetic, and the way out to a personal account is one action away. Nothing for other accounts.
 */
export async function DemoNotice({ label, leave }: { label: string; leave: string }) {
  const user = await getCurrentUser();
  if (!user) return null;
  const db = await createClient();
  const { data } = await db.from("profiles").select("is_demo").eq("user_id", user.id).maybeSingle();
  if (data?.is_demo !== true) return null;
  return (
    <form action={signOut} className="demo-notice" role="note">
      <span className="demo-notice-dot" aria-hidden="true" />
      <span>{label}</span>
      <button type="submit" className="demo-notice-leave">
        {leave}
      </button>
    </form>
  );
}
