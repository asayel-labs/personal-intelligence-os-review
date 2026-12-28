/**
 * Dream Mode (ARCHITECTURE §8) — the pure part: candidate selection, dedupe against earlier
 * proposals, findings that need no model (stale decisions, knowledge gaps), the
 * stored run state (`dream_runs.stats`, ids and counts only) and its step machine. No I/O, so
 * every rule here is unit-tested (tests/unit/dream.test.ts).
 */
import type { MemoryKind, RelationType } from "../supabase/types.ts";

// ── Steps and bounds ─────────────────────────────────────────────────────────

export const DREAM_STEPS = ["duplicates", "relationships", "conflicts", "decisions", "gaps", "discoveries"] as const;
export type DreamStep = (typeof DREAM_STEPS)[number];

/** Hard cap on model calls per run ("Dream steps capped"). Planned maximum is 6. */
export const MAX_CALLS = 8;
/** Model calls each step may make at most (0 = pure SQL/TS). */
export const STEP_CALLS: Record<DreamStep, number> = { duplicates: 1, relationships: 1, conflicts: 3, decisions: 0, gaps: 0, discoveries: 2 };

export const LIMITS = {
  /** Current memories compared per run (most recently recorded first). */
  memories: 200,
  /** Candidate pairs sent to the model per step. */
  duplicatePairs: 6,
  bridgePairs: 5,
  coCitedPairs: 3,
  /** Recent versions given to the conflict judge (one call each). */
  conflictVersions: 3,
  /** Findings listed per kind. */
  findings: 10,
  /** Memory texts given to the discoveries digest. */
  digestItems: 16,
  /** Earlier Dream proposals read for dedupe. */
  priorProposals: 1000,
} as const;

export const STALE_DAYS = 60;

export const THRESHOLDS = {
  /** Same-kind pairs at or above this cosine are duplicate candidates. */
  duplicateCosine: 0.9,
  /** …or titles at least this similar (bigram Dice), when the texts are not far apart. */
  duplicateTitle: 0.8,
  duplicateTitleCosineFloor: 0.75,
  /** Without vectors: word overlap (Jaccard) that marks a duplicate candidate. */
  duplicateWords: 0.6,
  /** Serendipity: moderate similarity — related enough to explain, far enough to be unexpected. */
  bridgeMin: 0.4,
  bridgeMax: 0.8,
  /** Lexical fallback window when either side has no vector. */
  bridgeWordsMin: 0.08,
  bridgeWordsMax: 0.35,
} as const;

// ── Text similarity (normalised for Arabic and English) ──────────────────────

/** Lowercase, NFC, no Arabic diacritics/tatweel, unified alef/ya/ta marbuta, collapsed spaces. */
export function normalizeText(s: string): string {
  return s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/gu, "")
    .replace(/[أإآ]/gu, "ا")
    .replace(/ى/gu, "ي")
    .replace(/ة/gu, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  const t = normalizeText(s).replace(/ /g, "");
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Sørensen–Dice over character bigrams: 1 for identical titles (after normalisation), 0 for disjoint. */
export function titleSimilarity(a: string, b: string): number {
  const x = bigrams(a);
  const y = bigrams(b);
  let nx = 0;
  let ny = 0;
  let both = 0;
  for (const v of x.values()) nx += v;
  for (const v of y.values()) ny += v;
  if (nx === 0 || ny === 0) return normalizeText(a) !== "" && normalizeText(a) === normalizeText(b) ? 1 : 0;
  for (const [g, v] of x) both += Math.min(v, y.get(g) ?? 0);
  return (2 * both) / (nx + ny);
}

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has", "not", "but", "you", "our", "will",
  "التي", "الذي", "هذا", "هذه", "ذلك", "على", "الي", "الى", "من", "في", "عن", "مع", "كان", "كانت", "لكن", "ان", "او", "ثم", "بعد", "قبل", "كل",
]);

export function wordSet(s: string): Set<string> {
  return new Set(normalizeText(s).split(" ").filter((w) => w.length >= 3 && !STOP.has(w)));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

/** pgvector text ("[0.1,0.2,…]") → numbers; null for anything else. */
export function parseVector(v: unknown): number[] | null {
  if (Array.isArray(v)) return v.every((x) => typeof x === "number") ? (v as number[]) : null;
  if (typeof v !== "string" || !v.startsWith("[")) return null;
  const xs = v.slice(1, -1).split(",").map(Number);
  return xs.length > 0 && xs.every(Number.isFinite) ? xs : null;
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

// ── Graph helpers ────────────────────────────────────────────────────────────

export type LinkLite = { from: string; to: string; relation: RelationType };

/** Undirected adjacency of current links. */
export function adjacency(links: LinkLite[]): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const add = (a: string, b: string) => adj.set(a, (adj.get(a) ?? new Set()).add(b));
  for (const l of links) {
    if (l.from === l.to) continue;
    add(l.from, l.to);
    add(l.to, l.from);
  }
  return adj;
}

/** True when a and b are the same memory or connected by a path of at most two links. */
export function withinTwoHops(adj: Map<string, Set<string>>, a: string, b: string): boolean {
  if (a === b) return true;
  const na = adj.get(a);
  const nb = adj.get(b);
  if (!na || !nb) return false;
  if (na.has(b)) return true;
  const [small, big] = na.size <= nb.size ? [na, nb] : [nb, na];
  for (const m of small) if (big.has(m)) return true;
  return false;
}

/** Projects each memory belongs to: itself if it is a project, plus any project it is linked to. */
export function projectsOf(memories: { memoryId: string; kind: MemoryKind }[], links: LinkLite[]): Map<string, Set<string>> {
  const kind = new Map(memories.map((m) => [m.memoryId, m.kind]));
  const out = new Map<string, Set<string>>();
  const add = (m: string, p: string) => out.set(m, (out.get(m) ?? new Set()).add(p));
  for (const m of memories) if (m.kind === "project") add(m.memoryId, m.memoryId);
  for (const l of links) {
    if (kind.get(l.to) === "project") add(l.from, l.to);
    if (kind.get(l.from) === "project") add(l.to, l.from);
  }
  return out;
}

// ── never propose the same pair twice ────────────────────────────

export type PairClass = "merge" | "link";

/** Order-independent key of a proposal pair: a rejected A↔B blocks B↔A too, whatever the relation. */
export function pairKey(cls: PairClass, a: string, b: string): string {
  return a < b ? `${cls}:${a}|${b}` : `${cls}:${b}|${a}`;
}

// ── Never send the model a pair it already judged while both texts are unchanged ──

/** Runs whose judgements are reused (the same window as the conflict step's "checked before"). */
export const JUDGED_LOOKBACK_RUNS = 20;

/** Order-independent key of two versions: a new version of either memory makes a new key. */
export function versionPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Memory pairs (as proposal pair keys of `cls`) whose current versions were judged in an earlier
 * run. Passed to the candidate functions as blocked, so the next-best unjudged pairs are offered
 * instead of the same ones again; after an edit, the pair is judged afresh.
 */
export function judgedPairs(
  priorRuns: DreamStats[],
  step: "duplicates" | "relationships",
  cls: PairClass,
  currentVersion: Map<string, string>,
): Set<string> {
  const judged = new Set(priorRuns.flatMap((r) => r.steps[step]?.judged ?? []));
  const out = new Set<string>();
  if (!judged.size) return out;
  const ids = [...currentVersion.keys()];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (judged.has(versionPairKey(currentVersion.get(ids[i])!, currentVersion.get(ids[j])!))) out.add(pairKey(cls, ids[i], ids[j]));
    }
  }
  return out;
}

/** Canonical digest input: the same findings over the same versions give the same key. */
export function digestInput(lines: string[]): string {
  return [...lines].sort().join("\n");
}

/** The earlier digest to reuse for an identical input, if any. */
export function reusableDigest(priorRuns: DreamStats[], key: string): StepStat | null {
  for (const r of priorRuns) {
    const d = r.steps.discoveries;
    if (d?.status === "done" && d.digest_key === key && d.message_id) return d;
  }
  return null;
}

export type PriorProposal = { type: string; origin: string; status: string; payload: unknown };

/**
 * Pairs an earlier Dream already proposed. Every status blocks: rejected ones must not come back
 *, pending ones are already waiting for review, and approved ones are already
 * applied (or were deliberately undone by the user afterwards). Redacted payloads carry no ids.
 */
export function blockedPairs(rows: PriorProposal[]): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.origin !== "dream" && r.origin !== "serendipity") continue;
    const p = r.payload && typeof r.payload === "object" && !Array.isArray(r.payload) ? (r.payload as Record<string, unknown>) : {};
    const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : null);
    if (r.type === "merge") {
      const a = s("keep_memory_id");
      const b = s("merge_memory_id");
      if (a && b) out.add(pairKey("merge", a, b));
    } else if (r.type === "link") {
      const a = s("from_memory_id");
      const b = s("to_memory_id");
      if (a && b) out.add(pairKey("link", a, b));
    }
  }
  return out;
}

/**
 * Memories named by a Dream merge that still awaits review. A new run leaves them alone: a link
 * or a second merge proposed now could no longer apply once that merge is approved.
 */
export function pendingMergeMembers(rows: PriorProposal[]): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.type !== "merge" || r.status !== "pending" || (r.origin !== "dream" && r.origin !== "serendipity")) continue;
    const p = r.payload && typeof r.payload === "object" && !Array.isArray(r.payload) ? (r.payload as Record<string, unknown>) : {};
    for (const k of ["keep_memory_id", "merge_memory_id"]) if (typeof p[k] === "string") out.add(p[k] as string);
  }
  return out;
}

// ── Candidates ───────────────────────────────────────────────────────────────

export type DreamItem = {
  memoryId: string;
  versionId: string;
  kind: MemoryKind;
  title: string;
  text: string;
  /** Embedding of the current version (stored, or computed for this run only); null if unavailable. */
  vector: number[] | null;
  /** Sources the current version was extracted from or cites. */
  sourceIds: string[];
};

export type Pair = { a: string; b: string; score: number };
export type CoCitedPair = Pair & { sourceId: string };

const byScore = (x: Pair, y: Pair) => y.score - x.score || (x.a + x.b).localeCompare(y.a + y.b);

/**
 * High-similarity same-kind pairs → merge candidates. Each memory appears in at most one pair
 * (two merges touching the same memory could not both be applied). Bounded by `limit`.
 */
export function duplicateCandidates(items: DreamItem[], blocked: Set<string>, limit: number = LIMITS.duplicatePairs): Pair[] {
  const T = THRESHOLDS;
  const words = items.map((i) => wordSet(i.text));
  const all: Pair[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const x = items[i];
      const y = items[j];
      if (x.kind !== y.kind || x.memoryId === y.memoryId || blocked.has(pairKey("merge", x.memoryId, y.memoryId))) continue;
      const title = titleSimilarity(x.title, y.title);
      let score: number | null = null;
      if (x.vector && y.vector) {
        const cos = cosine(x.vector, y.vector);
        if (cos >= T.duplicateCosine || (title >= T.duplicateTitle && cos >= T.duplicateTitleCosineFloor)) score = Math.max(cos, title);
      } else {
        const overlap = jaccard(words[i], words[j]);
        if (title >= T.duplicateTitle || overlap >= T.duplicateWords) score = Math.max(title, overlap);
      }
      if (score !== null) all.push({ a: x.memoryId, b: y.memoryId, score });
    }
  }
  all.sort(byScore);
  const used = new Set<string>();
  const out: Pair[] = [];
  for (const p of all) {
    if (out.length >= limit) break;
    if (used.has(p.a) || used.has(p.b)) continue;
    used.add(p.a);
    used.add(p.b);
    out.push(p);
  }
  return out;
}

/**
 * Serendipity (ARCHITECTURE §4): moderate similarity, NO path of ≤ 2 links between them, and
 * different kinds or different projects. Memories already in a merge candidate are left out,
 * so a link is never proposed to something that may be merged away. Each memory appears in at
 * most two bridges, to keep the batch varied. Bounded by `limit`.
 */
export function bridgeCandidates(
  items: DreamItem[],
  links: LinkLite[],
  blocked: Set<string>,
  exclude: Set<string>,
  limit: number = LIMITS.bridgePairs,
): Pair[] {
  const T = THRESHOLDS;
  const adj = adjacency(links);
  const projects = projectsOf(items, links);
  const words = items.map((i) => wordSet(i.text));
  const all: Pair[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const x = items[i];
      const y = items[j];
      if (exclude.has(x.memoryId) || exclude.has(y.memoryId)) continue;
      const px = projects.get(x.memoryId);
      const py = projects.get(y.memoryId);
      const differentProjects = Boolean(px?.size && py?.size && ![...px!].some((p) => py!.has(p)));
      if (x.kind === y.kind && !differentProjects) continue;
      if (withinTwoHops(adj, x.memoryId, y.memoryId) || blocked.has(pairKey("link", x.memoryId, y.memoryId))) continue;
      let score: number;
      let inWindow: boolean;
      if (x.vector && y.vector) {
        score = cosine(x.vector, y.vector);
        inWindow = score >= T.bridgeMin && score < T.bridgeMax;
      } else {
        score = jaccard(words[i], words[j]);
        inWindow = score >= T.bridgeWordsMin && score < T.bridgeWordsMax;
      }
      if (inWindow) all.push({ a: x.memoryId, b: y.memoryId, score });
    }
  }
  all.sort(byScore);
  const uses = new Map<string, number>();
  const out: Pair[] = [];
  for (const p of all) {
    if (out.length >= limit) break;
    if ((uses.get(p.a) ?? 0) >= 2 || (uses.get(p.b) ?? 0) >= 2) continue;
    uses.set(p.a, (uses.get(p.a) ?? 0) + 1);
    uses.set(p.b, (uses.get(p.b) ?? 0) + 1);
    out.push(p);
  }
  return out;
}

/**
 * Memories that rest on the same source but are not linked to each other. Smaller groups first
 * (a source behind two memories says more than one behind twenty); at most two pairs per source.
 */
export function coCitedPairs(
  items: DreamItem[],
  links: LinkLite[],
  blocked: Set<string>,
  exclude: Set<string>,
  limit: number = LIMITS.coCitedPairs,
): CoCitedPair[] {
  const adj = adjacency(links);
  const bySource = new Map<string, string[]>();
  for (const it of items) {
    if (exclude.has(it.memoryId)) continue;
    for (const s of new Set(it.sourceIds)) bySource.set(s, [...(bySource.get(s) ?? []), it.memoryId]);
  }
  const groups = [...bySource].filter(([, ms]) => ms.length >= 2).sort((x, y) => x[1].length - y[1].length || x[0].localeCompare(y[0]));
  const out: CoCitedPair[] = [];
  const seen = new Set<string>();
  for (const [sourceId, ms] of groups) {
    let perSource = 0;
    const sorted = [...ms].sort();
    for (let i = 0; i < sorted.length && perSource < 2; i++) {
      for (let j = i + 1; j < sorted.length && perSource < 2; j++) {
        const a = sorted[i];
        const b = sorted[j];
        const key = pairKey("link", a, b);
        if (seen.has(key) || blocked.has(key) || adj.get(a)?.has(b)) continue;
        seen.add(key);
        out.push({ a, b, score: 1 / ms.length, sourceId });
        perSource++;
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

// ── Findings without a model (steps 4–5) ─────────────────────────────────────

export type DecisionVersion = { memory_id: string; sys_from: string; valid_from?: string };

/**
 * Decision memories whose newest current version is older than `days` (oldest first). A change writes
 * its new version and the carried copy of the earlier period in the same instant: on a tie the version
 * valid latest (today's) represents the decision, never the copy of its past.
 */
export function staleDecisions<T extends DecisionVersion>(rows: T[], nowMs: number, days: number = STALE_DAYS, limit: number = LIMITS.findings): T[] {
  const cutoff = nowMs - days * 86_400_000;
  const latest = new Map<string, T>();
  for (const v of rows) {
    const seen = latest.get(v.memory_id);
    const later = !seen || Date.parse(seen.sys_from) < Date.parse(v.sys_from)
      || (Date.parse(seen.sys_from) === Date.parse(v.sys_from) && Date.parse(v.valid_from ?? "") > Date.parse(seen.valid_from ?? ""));
    if (later) latest.set(v.memory_id, v);
  }
  return [...latest.values()]
    .filter((v) => Date.parse(v.sys_from) < cutoff)
    .sort((a, b) => Date.parse(a.sys_from) - Date.parse(b.sys_from) || a.memory_id.localeCompare(b.memory_id))
    .slice(0, limit);
}

export type Gaps = { goals: string[]; projects: string[]; people: string[] };

/**
 * Knowledge gaps (ARCHITECTURE §8 step 5): goals no `advances_goal` link points at, projects not
 * linked to any decision, people with no links at all. Ids only, each list bounded.
 */
export function knowledgeGaps(memories: { memoryId: string; kind: MemoryKind }[], links: LinkLite[], limit: number = LIMITS.findings): Gaps {
  const kind = new Map(memories.map((m) => [m.memoryId, m.kind]));
  const advanced = new Set<string>();
  const decided = new Set<string>();
  const linked = new Set<string>();
  for (const l of links) {
    linked.add(l.from);
    linked.add(l.to);
    if (l.relation === "advances_goal") {
      advanced.add(l.to);
      advanced.add(l.from);
    }
    if (kind.get(l.to) === "decision") decided.add(l.from);
    if (kind.get(l.from) === "decision") decided.add(l.to);
  }
  const pick = (k: MemoryKind, keep: (id: string) => boolean) =>
    memories.filter((m) => m.kind === k && keep(m.memoryId)).map((m) => m.memoryId).sort().slice(0, limit);
  return {
    goals: pick("goal", (id) => !advanced.has(id)),
    projects: pick("project", (id) => !decided.has(id)),
    people: pick("person", (id) => !linked.has(id)),
  };
}

// ── Stored run state (dream_runs.stats): ids and counts only ─────────────────

export type SkipReason = "ai_unavailable" | "rate_limited" | "call_cap" | "nothing_to_check" | "unchanged" | "no_changes";
export type FailReason = "model" | "invalid_output" | "timeout" | "error";

export type StepStat = {
  status: "done" | "skipped" | "failed";
  reason?: SkipReason | FailReason;
  calls: number;
  tokens: number;
  candidates?: number;
  proposed?: number;
  proposal_ids?: string[];
  /** conflicts: versions judged; decisions: stale decision memories. */
  ids?: string[];
  conflict_ids?: string[];
  gaps?: Gaps;
  message_id?: string;
  claims?: number;
  downgraded?: number;
  /** duplicates/relationships: pairs the model already judged, as version-pair keys. */
  judged?: string[];
  /** discoveries: hash of the digest input; an identical input reuses the earlier digest. */
  digest_key?: string;
};

export type DreamStats = {
  v: 1;
  /** Compare-and-swap revision: every claim and every step write increments it. */
  rev: number;
  lease: { token: string; until: string } | null;
  /** Index into DREAM_STEPS of the next step to run; DREAM_STEPS.length when finished. */
  next: number;
  calls: number;
  batch_id: string | null;
  /** Candidate pairs prepared in step 1 for step 2 (memory ids). */
  plan: { bridges: [string, string][]; cocited: [string, string, string][] };
  steps: Partial<Record<DreamStep, StepStat>>;
  /** Hash of what Dream reads (current versions, links, locale, AI availability); set by step 1. */
  fingerprint?: string;
  /** True when step 1 found the same fingerprint as an exhausted earlier run: AI steps make no call. */
  no_changes?: boolean;
};

export function initialStats(): DreamStats {
  return { v: 1, rev: 0, lease: null, next: 0, calls: 0, batch_id: null, plan: { bridges: [], cocited: [] }, steps: {} };
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Defensive read of stored stats: unknown shapes become a fresh (finished-looking) state, never a crash. */
export function parseStats(raw: unknown): DreamStats {
  const base = initialStats();
  if (!isObj(raw) || raw.v !== 1) return { ...base, next: DREAM_STEPS.length };
  const lease = isObj(raw.lease) && typeof raw.lease.token === "string" && typeof raw.lease.until === "string" ? { token: raw.lease.token, until: raw.lease.until } : null;
  const plan = isObj(raw.plan) ? raw.plan : {};
  const pairs = (v: unknown, n: number) =>
    Array.isArray(v) ? v.filter((p): p is string[] => Array.isArray(p) && p.length === n && p.every((x) => typeof x === "string")) : [];
  return {
    v: 1,
    rev: Number.isInteger(raw.rev) ? (raw.rev as number) : 0,
    lease,
    next: Number.isInteger(raw.next) ? Math.min(Math.max(raw.next as number, 0), DREAM_STEPS.length) : DREAM_STEPS.length,
    calls: Number.isInteger(raw.calls) ? (raw.calls as number) : 0,
    batch_id: typeof raw.batch_id === "string" ? raw.batch_id : null,
    plan: { bridges: pairs(plan.bridges, 2) as [string, string][], cocited: pairs(plan.cocited, 3) as [string, string, string][] },
    steps: isObj(raw.steps) ? (raw.steps as DreamStats["steps"]) : {},
    ...(typeof raw.fingerprint === "string" ? { fingerprint: raw.fingerprint } : {}),
    ...(raw.no_changes === true ? { no_changes: true } : {}),
  };
}

const AI_STEPS = ["duplicates", "relationships", "conflicts", "discoveries"] as const;

/**
 * True when an earlier finished run saw exactly this knowledge (same fingerprint) and left no model
 * work behind: no candidate pairs, no unchecked recent versions, a finished digest. Then the AI steps
 * of a new run cannot find anything new, so they make no call (the user's rule: time passing alone
 * is no reason to analyse again). Any skipped or failed AI step (Free Mode, rate limit, call cap,
 * model error) means work was left, so the next run computes normally.
 */
export function exhaustedRun(prior: DreamStats, fingerprint: string): boolean {
  if (prior.fingerprint !== fingerprint || prior.next < DREAM_STEPS.length) return false;
  if (prior.no_changes) return true;
  const st = prior.steps;
  if (AI_STEPS.some((k) => st[k]?.status !== "done")) return false;
  return (st.duplicates?.candidates ?? 0) === 0 && (st.relationships?.candidates ?? 0) === 0 && st.conflicts?.reason === "nothing_to_check";
}

export function leaseFree(stats: DreamStats, nowMs: number): boolean {
  return !stats.lease || Date.parse(stats.lease.until) <= nowMs;
}

/** Model calls a step may still make without breaking the per-run cap. */
export function callsAllowed(stats: DreamStats, step: DreamStep): number {
  return Math.max(0, Math.min(STEP_CALLS[step], MAX_CALLS - stats.calls));
}

export type StepState = "done" | "skipped" | "failed" | "active" | "pending";

/** Progress shown by the UI (one entry per step, in order). */
export function progress(stats: DreamStats, running: boolean): { step: DreamStep; state: StepState; stat?: StepStat }[] {
  return DREAM_STEPS.map((step, i) => {
    const stat = stats.steps[step];
    if (stat) return { step, state: stat.status, stat };
    if (i === stats.next && running) return { step, state: "active" };
    return { step, state: "pending" };
  });
}
