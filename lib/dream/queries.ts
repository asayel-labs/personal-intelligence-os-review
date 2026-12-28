import "server-only";
import { todaysVersions } from "@/lib/memory/current";
import type { Ctx } from "@/lib/memory/service";
import { loadCitedRecords } from "@/lib/evidence/records";
import { validateClaims } from "@/lib/evidence/validate";
import type { CheckedClaim, Claim } from "@/lib/evidence/types";
import type { SourceRef } from "@/lib/assistant/answer";
import type { ConflictKind, ConflictRelation, ConflictStatus, Json, KnowledgeOrigin, ProposalStatus } from "@/lib/supabase/types";
import { keepVerdict } from "./prompts";
import { DREAM_STEPS, parseStats, type DreamStats, type Gaps } from "./plan";

/**
 * Read models for the Dream screens. Titles are read live from current versions, so a memory
 * deleted after the run simply disappears from its findings (stats keep ids only).
 */
export type RunStatus = "running" | "done" | "failed" | "aborted";

export type RunSummary = {
  id: string;
  status: RunStatus;
  createdAt: string;
  finishedAt: string | null;
  tokensUsed: number;
  calls: number;
  proposals: number;
  conflicts: number;
  stale: number;
  gaps: number;
  stepsDone: number;
};

const summarize = (stats: DreamStats) => {
  const st = stats.steps;
  const g = st.gaps?.gaps;
  return {
    calls: stats.calls,
    proposals: (st.duplicates?.proposed ?? 0) + (st.relationships?.proposed ?? 0),
    conflicts: new Set(st.conflicts?.conflict_ids ?? []).size,
    stale: st.decisions?.ids?.length ?? 0,
    gaps: g ? g.goals.length + g.projects.length + g.people.length : 0,
    stepsDone: DREAM_STEPS.filter((s) => st[s]).length,
  };
};

export async function listRuns(ctx: Ctx, limit = 10): Promise<RunSummary[]> {
  const { data, error } = await ctx.db
    .from("dream_runs")
    .select("id, status, stats, tokens_used, created_at, finished_at")
    .order("created_at", { ascending: false })
    .limit(Math.min(limit, 50));
  if (error) throw new Error("could not load dream runs");
  return (data ?? []).map((r) => ({
    id: r.id,
    status: r.status as RunStatus,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    tokensUsed: r.tokens_used,
    ...summarize(parseStats(r.stats)),
  }));
}

type Titled = { memoryId: string; title: string | null };

export type MergeFinding = { id: string; status: ProposalStatus; redacted: boolean; keep: Titled; merge: Titled; reason: string };
export type LinkFinding = { id: string; status: ProposalStatus; redacted: boolean; origin: KnowledgeOrigin; from: Titled; to: Titled; relation: string; reason: string };
export type ConflictFinding = {
  id: string; relation: ConflictRelation; kind: ConflictKind | null; status: ConflictStatus; explanation: string | null;
  a: Titled & { versionId: string }; b: Titled & { versionId: string };
};
export type StaleFinding = Titled & { since: string | null };
export type Digest = { redacted: boolean; claims: CheckedClaim[]; sources: SourceRef[]; createdAt: string } | null;

export type RunView = {
  id: string;
  status: RunStatus;
  createdAt: string;
  finishedAt: string | null;
  tokensUsed: number;
  stats: DreamStats;
  batch: { id: string; pending: number } | null;
  merges: MergeFinding[];
  links: LinkFinding[];
  conflicts: ConflictFinding[];
  stale: StaleFinding[];
  gaps: { goals: Titled[]; projects: Titled[]; people: Titled[] };
  digest: Digest;
};

const obj = (v: Json | null | undefined): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const s = (v: unknown) => (typeof v === "string" ? v : null);

/** Current title (and last change) of each memory; absent when it no longer has a current version. */
async function currentTitles(ctx: Ctx, memoryIds: string[]) {
  const out = new Map<string, { title: string | null; since: string }>();
  const ids = [...new Set(memoryIds)].slice(0, 200);
  if (!ids.length) return out;
  const { data } = await ctx.db
    .from("memory_versions")
    .select("memory_id, title, sys_from, valid_from, retracted")
    .in("memory_id", ids)
    .is("sys_to", null);
  for (const [id, v] of todaysVersions((data ?? []).filter((v) => !v.retracted))) out.set(id, { title: v.title, since: v.sys_from });
  return out;
}

export async function loadRun(ctx: Ctx, runId: string): Promise<RunView | null> {
  const { data: run, error } = await ctx.db.from("dream_runs").select("id, status, stats, tokens_used, created_at, finished_at").eq("id", runId).maybeSingle();
  if (error) throw new Error("could not load the dream run");
  if (!run) return null;
  const stats = parseStats(run.stats);
  const st = stats.steps;
  const gaps: Gaps = st.gaps?.gaps ?? { goals: [], projects: [], people: [] };

  const [{ data: props }, { data: conflicts }, digest] = await Promise.all([
    stats.batch_id
      ? ctx.db.from("proposals").select("id, type, status, origin, payload, edited_payload, redacted_at").eq("batch_id", stats.batch_id).order("created_at").order("id")
      : Promise.resolve({ data: [] }),
    st.conflicts?.conflict_ids?.length
      ? ctx.db.from("conflicts").select("id, version_a, version_b, relation, kind, status, explanation").in("id", [...new Set(st.conflicts.conflict_ids)])
      : Promise.resolve({ data: [] }),
    loadDigest(ctx, st.discoveries?.message_id),
  ]);

  const conflictVersionIds = (conflicts ?? []).flatMap((c) => [c.version_a, c.version_b]);
  const { data: cv } = conflictVersionIds.length
    ? await ctx.db.from("memory_versions").select("id, memory_id, title").in("id", conflictVersionIds)
    : { data: [] as { id: string; memory_id: string; title: string | null }[] };
  const versionInfo = new Map((cv ?? []).map((v) => [v.id, v]));

  const memoryIds = [
    ...(props ?? []).flatMap((p) => {
      const pl = obj(p.payload);
      return [s(pl.keep_memory_id), s(pl.merge_memory_id), s(pl.from_memory_id), s(pl.to_memory_id)].filter((x): x is string => Boolean(x));
    }),
    ...(st.decisions?.ids ?? []),
    ...gaps.goals, ...gaps.projects, ...gaps.people,
  ];
  const titles = await currentTitles(ctx, memoryIds);
  const titled = (id: string | null): Titled => ({ memoryId: id ?? "", title: id ? titles.get(id)?.title ?? null : null });
  const present = (id: string) => titles.has(id);

  const merges: MergeFinding[] = [];
  const links: LinkFinding[] = [];
  for (const p of props ?? []) {
    const redacted = p.redacted_at !== null;
    const pl = obj(p.payload);
    if (p.type === "merge") {
      merges.push({ id: p.id, status: p.status, redacted, keep: titled(s(pl.keep_memory_id)), merge: titled(s(pl.merge_memory_id)), reason: s(pl.reason) ?? "" });
    } else if (p.type === "link") {
      links.push({
        id: p.id, status: p.status, redacted, origin: p.origin,
        from: titled(s(pl.from_memory_id)), to: titled(s(pl.to_memory_id)), relation: s(pl.relation_type) ?? "relates_to", reason: s(pl.reason) ?? "",
      });
    }
  }

  return {
    id: run.id,
    status: run.status as RunStatus,
    createdAt: run.created_at,
    finishedAt: run.finished_at,
    tokensUsed: run.tokens_used,
    stats,
    batch: stats.batch_id ? { id: stats.batch_id, pending: (props ?? []).filter((p) => p.status === "pending" && !p.redacted_at).length } : null,
    merges,
    links,
    conflicts: (conflicts ?? []).map((c) => {
      const a = versionInfo.get(c.version_a);
      const b = versionInfo.get(c.version_b);
      return {
        id: c.id, relation: c.relation, kind: c.kind, status: c.status, explanation: c.explanation,
        a: { versionId: c.version_a, memoryId: a?.memory_id ?? "", title: a?.title ?? null },
        b: { versionId: c.version_b, memoryId: b?.memory_id ?? "", title: b?.title ?? null },
      };
    }),
    stale: (st.decisions?.ids ?? []).filter(present).map((id) => ({ ...titled(id), since: titles.get(id)?.since ?? null })),
    gaps: { goals: gaps.goals.filter(present).map(titled), projects: gaps.projects.filter(present).map(titled), people: gaps.people.filter(present).map(titled) },
    digest,
  };
}

/**
 * The stored digest, re-validated on read (layer 1, the stored support verdict kept) against the versions the model was given,
 * as visible when it was written: a cited memory deleted since then redacts the whole message
 * (migration 0600); one superseded since then turns its fact into "outdated".
 */
async function loadDigest(ctx: Ctx, messageId: string | undefined): Promise<Digest> {
  if (!messageId) return null;
  const { data: m } = await ctx.db.from("messages").select("id, claims, retrieval, created_at, redacted_at").eq("id", messageId).maybeSingle();
  if (!m) return null;
  if (m.redacted_at) return { redacted: true, claims: [], sources: [], createdAt: m.created_at };
  const stored = Array.isArray(m.claims) ? (m.claims as unknown as CheckedClaim[]) : [];
  const claims: Claim[] = stored.map((c) => ({
    text: c.text,
    kind: c.proposedKind ?? c.kind,
    citations: (c.citations ?? []).map((x) => ({ type: x.type, id: x.id, ...(x.quote ? { quote: x.quote } : {}) })),
  }));
  const allowed = new Set((Array.isArray(m.retrieval) ? (m.retrieval as { type?: string; id?: string }[]) : []).map((r) => `${r.type}:${r.id}`));
  const records = new Map([...(await loadCitedRecords(ctx.db, claims, m.created_at))].filter(([k]) => allowed.has(k)));
  const checked = validateClaims(claims, records).map((c, i) => keepVerdict(c, stored[i]));
  const sources: SourceRef[] = [...records.values()].map((r) => ({ type: r.type, id: r.id, memoryId: r.memoryId ?? null, sourceId: r.sourceId ?? null, title: r.title ?? "" }));
  return { redacted: false, claims: checked, sources, createdAt: m.created_at };
}
