import "server-only";
import type { ServerClient } from "@/lib/supabase/server";
import type { CitedRecord, Claim } from "./types";

/**
 * Loads every record cited by `claims` through the user's own client (RLS = ownership check)
 * and computes as-of visibility from each record's own system time.
 */
export async function loadCitedRecords(db: ServerClient, claims: Claim[], asOfSys?: string): Promise<Map<string, CitedRecord>> {
  const t = asOfSys ? Date.parse(asOfSys) : Date.now();
  const versionIds = new Set<string>();
  const chunkIds = new Set<string>();
  for (const c of claims) for (const ref of c.citations) (ref.type === "version" ? versionIds : chunkIds).add(ref.id);
  const out = new Map<string, CitedRecord>();

  if (versionIds.size) {
    const { data } = await db
      .from("memory_versions")
      .select("id, memory_id, version_no, title, content, valid_from, sys_from, sys_to, retracted, redacted_at, origin, proposal_id, source_id")
      .in("id", [...versionIds]);
    const vSources = [...new Set((data ?? []).map((v) => v.source_id).filter((x): x is string => Boolean(x)))];
    const vTitles = new Map<string, string>();
    if (vSources.length) {
      const { data: s } = await db.from("sources").select("id, title").in("id", vSources);
      for (const row of s ?? []) vTitles.set(row.id, row.title);
    }
    for (const v of data ?? []) {
      if (v.redacted_at || v.retracted || v.content == null) continue; // nothing quotable remains
      const from = Date.parse(v.sys_from);
      const to = v.sys_to ? Date.parse(v.sys_to) : Infinity;
      out.set(`version:${v.id}`, {
        type: "version", id: v.id, memoryId: v.memory_id, title: v.title ?? undefined,
        text: `${v.title ?? ""}\n${v.content}`,
        visibleAtAsOf: from <= t && t < to,
        supersededNow: v.sys_to !== null,
        origin: v.origin ?? undefined,
        viaProposal: v.proposal_id != null && v.origin !== "blind_spot", // the owner's own answer
        sourceTitle: v.source_id ? vTitles.get(v.source_id) : undefined,
        sourceId: v.source_id ?? undefined,
        versionNo: v.version_no,
        recordedAt: v.sys_from,
        validFrom: v.valid_from,
      });
    }
  }
  if (chunkIds.size) {
    const { data } = await db.from("source_chunks").select("id, source_id, content, created_at").in("id", [...chunkIds]);
    const sourceIds = [...new Set((data ?? []).map((c) => c.source_id))];
    const sources = new Map<string, { title: string; ingested_at: string }>();
    if (sourceIds.length) {
      const { data: s } = await db.from("sources").select("id, title, ingested_at").in("id", sourceIds);
      for (const row of s ?? []) sources.set(row.id, row);
    }
    for (const c of data ?? []) {
      const src = sources.get(c.source_id);
      if (!src) continue;
      out.set(`chunk:${c.id}`, {
        type: "chunk", id: c.id, sourceId: c.source_id, title: src.title, text: c.content,
        visibleAtAsOf: Date.parse(src.ingested_at) <= t && Date.parse(c.created_at) <= t,
        supersededNow: false,
        recordedAt: src.ingested_at,
      });
    }
  }
  return out;
}
