import "server-only";
import { STALE_DAYS, staleDecisions } from "@/lib/dream/plan";
import { changeFeed, openConflictCounts, type Ctx } from "./service";

/** Everything Today shows, from real data only (FR-TODAY). */
export async function todayData(ctx: Ctx) {
  // The list is capped for display; the counts are exact and shared with Memory Evolution (same scope:
  // open, split by conflictGroup so overlaps are never counted as contradictions).
  const [feed, conflictsRes, pendingRes, decisionsRes, conflictCounts] = await Promise.all([
    changeFeed(ctx, { limit: 5 }),
    ctx.db.from("conflicts").select("id, relation, kind, created_at, version_a, version_b").eq("status", "open").order("created_at", { ascending: false }).limit(5),
    ctx.db.from("proposals").select("id, batch_id").eq("status", "pending").limit(500),
    ctx.db.from("memories").select("id").eq("kind", "decision").eq("status", "active").limit(200),
    openConflictCounts(ctx),
  ]);
  const conflicts = conflictsRes.data ?? [];
  const batches = [...(pendingRes.data ?? []).reduce((m, p) => m.set(p.batch_id ?? "", (m.get(p.batch_id ?? "") ?? 0) + 1), new Map<string, number>())];

  const versionIds = conflicts.flatMap((c) => [c.version_a, c.version_b]);
  const titles = new Map<string, { title: string | null; memory_id: string }>();
  if (versionIds.length) {
    const { data } = await ctx.db.from("memory_versions").select("id, title, memory_id").in("id", versionIds);
    for (const v of data ?? []) titles.set(v.id, v);
  }

  const decisionIds = (decisionsRes.data ?? []).map((m) => m.id);
  let stale: { memory_id: string; title: string | null; sys_from: string; valid_from: string }[] = [];
  if (decisionIds.length) {
    const { data } = await ctx.db
      .from("memory_versions")
      .select("memory_id, title, sys_from, valid_from")
      .in("memory_id", decisionIds)
      .is("sys_to", null)
      .eq("retracted", false)
      .limit(400);
    stale = staleDecisions(data ?? [], Date.now(), STALE_DAYS, 5);
  }
  return { feed, conflicts, conflictCounts, titles, batches, stale };
}
