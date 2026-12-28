import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { toMemoryError } from "@/lib/memory/errors";
import type { ChangeLabel, LifeDomain } from "@/lib/supabase/types";
import type { EvoInput, EvoLink, EvoMemory, EvoVersion, Override } from "./model";

/**
 * Loader for Personal Evolution («تحوّلاتي»). Reads the owner's own rows under RLS (the
 * established read pattern of lib/memory) and maps them to the pure analysis input. Nothing is
 * written. Rule labels and domains are computed in code at read time: only the owner's
 * (or an approved AI) overrides are stored.
 */
const PAGE = 1000; // PostgREST max_rows
const MAX_ROWS = 20_000; // a personal brain; past this the analysis is refused rather than silently partial

async function all<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1);
    if (error) throw toMemoryError(error as Parameters<typeof toMemoryError>[0]);
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return out;
  }
  throw new Error("evolution: history too large to analyse in one request");
}

export async function loadEvolution(ctx: Ctx): Promise<EvoInput> {
  const db = ctx.db;
  const [versions, memories, links, labels, facets, evidence, conflicts] = await Promise.all([
    all((a, b) => db.from("memory_versions")
      .select("id, memory_id, version_no, title, content, change_type, change_reason, supersedes_version_id, retracted, valid_from, valid_to, sys_from, sys_to, redacted_at, epistemic_status, origin, source_id, source_deleted")
      .order("id").range(a, b)),
    all((a, b) => db.from("memories").select("id, kind, status, ai_access").order("id").range(a, b)),
    all((a, b) => db.from("memory_links").select("from_memory_id, to_memory_id, relation_type, valid_from, valid_to, sys_from, sys_to").order("id").range(a, b)),
    all((a, b) => db.from("version_labels").select("version_id, label, method").is("sys_to", null).order("id").range(a, b)),
    all((a, b) => db.from("memory_facets").select("memory_id, domain").is("sys_to", null).order("id").range(a, b)),
    all((a, b) => db.from("evidence").select("subject_version_id").not("subject_version_id", "is", null).is("sys_to", null).order("id").range(a, b)),
    all((a, b) => db.from("conflicts").select("version_a, version_b").eq("status", "open").eq("relation", "contradicts").order("id").range(a, b)),
  ]);
  const evidenceCount = new Map<string, number>();
  for (const e of evidence) if (e.subject_version_id) evidenceCount.set(e.subject_version_id, (evidenceCount.get(e.subject_version_id) ?? 0) + 1);
  return {
    versions: versions.map((v): EvoVersion => ({
      id: v.id, memoryId: v.memory_id, versionNo: v.version_no, title: v.title, content: v.content, changeType: v.change_type, reason: v.change_reason,
      supersedesId: v.supersedes_version_id, retracted: v.retracted, validFrom: v.valid_from, validTo: v.valid_to,
      sysFrom: v.sys_from, sysTo: v.sys_to, redacted: v.redacted_at !== null,
      epistemic: v.epistemic_status, origin: v.origin, sourceDeleted: v.source_deleted, hasSource: v.source_id !== null,
    })),
    memories: new Map(memories.map((m): [string, EvoMemory] => [m.id, { id: m.id, kind: m.kind, aiAccess: m.ai_access, merged: m.status === "merged" }])),
    links: links.map((l): EvoLink => ({
      from: l.from_memory_id, to: l.to_memory_id, relation: l.relation_type, validFrom: l.valid_from, validTo: l.valid_to, sysFrom: l.sys_from, sysTo: l.sys_to,
    })),
    labelOverrides: new Map(labels.map((l): [string, Override<ChangeLabel>] => [l.version_id, { value: l.label, method: l.method }])),
    domainOverrides: new Map(facets.map((f): [string, LifeDomain] => [f.memory_id, f.domain])),
    evidenceCount,
    openConflicts: new Set(conflicts.flatMap((c) => [c.version_a, c.version_b])),
    now: new Date().toISOString(),
  };
}

/** The owner relabels a change (e.g. "this was a correction, not a change in my life"). */
export async function setChangeLabel(ctx: Ctx, versionId: string, label: ChangeLabel): Promise<void> {
  const { error } = await ctx.db.rpc("set_change_label", { p_version_id: versionId, p_label: label, p_method: "user" });
  if (error) throw toMemoryError(error);
}

/** The owner moves a memory to another life domain. */
export async function setMemoryDomain(ctx: Ctx, memoryId: string, domain: LifeDomain): Promise<void> {
  const { error } = await ctx.db.rpc("set_memory_domain", { p_memory_id: memoryId, p_domain: domain });
  if (error) throw toMemoryError(error);
}
