import { requireUser } from "@/lib/auth/user";
import { createClient } from "@/lib/supabase/server";
import { context } from "@/lib/memory/service";
import { unindexed } from "@/lib/maintenance/service";
import { embeddingsConfigured } from "@/lib/ai/embeddings";
import { MaintenanceControls, type MaintenanceLabels } from "./MaintenanceControls";

/** Indexing status (counts only) and, for the demo account only, the reset control (J-Demo). */
export async function MaintenanceSection({ labels }: { labels: MaintenanceLabels }) {
  const user = await requireUser();
  const supabase = await createClient();
  const [{ data: profile }, status] = await Promise.all([
    supabase.from("profiles").select("is_demo").eq("user_id", user.id).maybeSingle(),
    unindexed(await context()),
  ]);
  return <MaintenanceControls labels={labels} pending={status.versions + status.chunks} isDemo={Boolean(profile?.is_demo)} canIndex={embeddingsConfigured(user.id)} />;
}
