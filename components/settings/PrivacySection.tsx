import { requireUser } from "@/lib/auth/user";
import { reauthValidUntilFor } from "@/lib/auth/reauth";
import { createClient } from "@/lib/supabase/server";
import type { Locale } from "@/lib/i18n/config";
import { PrivacyControls, type PrivacyLabels } from "./PrivacyControls";

/**
 * Export and account deletion, both behind a password confirmation from the last five minutes
 *. The server tells the page whether the current token is already fresh (e.g. right after
 * signing in); the export route and the delete action check it again on their own.
 */
export async function PrivacySection({ locale, labels }: { locale: Locale; labels: PrivacyLabels }) {
  const user = await requireUser();
  const db = await createClient();
  const [gate, { data: profile }] = await Promise.all([
    reauthValidUntilFor(db),
    db.from("profiles").select("is_demo").eq("user_id", user.id).maybeSingle(),
  ]);
  return (
    <PrivacyControls
      locale={locale}
      email={user.email ?? ""}
      isDemo={Boolean(profile?.is_demo)}
      initialUntil={gate?.userId === user.id ? gate.until : null}
      labels={labels}
    />
  );
}
