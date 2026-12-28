import { requireUser } from "@/lib/auth/user";
import { signOut } from "@/lib/auth/actions";
import { createClient } from "@/lib/supabase/server";
import { ProfileForm } from "./ProfileForm";

export async function AccountSection({
  labels,
}: {
  labels: { signedInAs: string; signOut: string; displayName: string; save: string; saved: string; error: string };
}) {
  const user = await requireUser();
  const supabase = await createClient();
  const { data: profile } = await supabase.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle();
  return (
    <div className="settings-body">
      <p>
        {labels.signedInAs} <bdi className="latin">{user.email}</bdi>
      </p>
      <form action={signOut}>
        <button type="submit" className="btn btn-line">
          {labels.signOut}
        </button>
      </form>
      <details className="fold">
        <summary>{labels.displayName}</summary>
        <ProfileForm defaultName={profile?.display_name ?? ""} labels={labels} />
      </details>
    </div>
  );
}
