// Personal Evolution («تحوّلاتي») — the analysis, pure and deterministic.
// Input: the owner's versions, memories, links and overrides as stored. Output: evolution events on
// the valid-time axis, chapters, a two-period comparison, insights with their basis, and the record
// of non-evolution changes (corrections, rewordings…). No model call; no write.
//
// Two clocks, never mixed: events sit at their VALID time (when it happened); `knownSince` is the
// RECORD time (when the brain learned it). `sysAt` selects what the brain knew at a moment: the
// default (now) reads "what I know now about my past"; a past `sysAt` reads "what I knew then".
import type { ChangeLabel, ChangeType, EpistemicStatus, KnowledgeOrigin, LifeDomain, MemoryKind, RelationType } from "../supabase/types.ts";
import { classifyTransition, effectiveLabel, labelVersion, stateOf, type LabelResult } from "./labels.ts";
import { STORY_DOMAINS, ruleDomain } from "./facets.ts";
import { jaccard, normalize, tokens } from "./text.ts";

export type EvoVersion = {
  id: string; memoryId: string; versionNo: number; title: string | null; content: string | null; changeType: ChangeType; reason?: string | null;
  supersedesId: string | null; retracted: boolean; validFrom: string; validTo: string | null; sysFrom: string; sysTo: string | null; redacted: boolean;
  /** Read by the blind-spot engine; the evolution analysis does not use them. */
  epistemic?: EpistemicStatus; origin?: KnowledgeOrigin; sourceDeleted?: boolean; hasSource?: boolean;
};
export type EvoMemory = { id: string; kind: MemoryKind; aiAccess: "allowed" | "private"; merged: boolean };
export type EvoLink = { from: string; to: string; relation: RelationType; validFrom: string; validTo: string | null; sysFrom: string; sysTo: string | null };
export type Override<T> = { value: T; method: "ai" | "user" };

export type EvoInput = {
  versions: EvoVersion[];
  memories: Map<string, EvoMemory>;
  links: EvoLink[];
  labelOverrides: Map<string, Override<ChangeLabel>>;
  domainOverrides: Map<string, LifeDomain>;
  evidenceCount: Map<string, number>;
  /** Versions in an open conflict (contradicts) that the owner has not settled yet. */
  openConflicts?: Set<string>;
  now: string;
};

export type Phase = "began" | "changed" | "ended";
export type Snap = { versionId: string; title: string | null; content: string | null; validFrom: string; validTo: string | null };
export type EvoEvent = {
  id: string; memoryId: string; kind: MemoryKind; domain: LifeDomain; phase: Phase;
  /** For `changed`: what kind of change (owner > AI > rules). */
  label: ChangeLabel | null; labelMethod: "rule" | "ai" | "user" | null; rule: string | null; ambiguous: boolean;
  /** Valid time of the event; `knownSince`: when the brain first recorded it. */
  at: string; knownSince: string;
  before: Snap | null; after: Snap | null;
  /** The version that carries this event (cited as its evidence). */
  versionId: string;
  /** The content of the new period was later corrected in the record (the change itself stands). */
  correctedInRecord: boolean;
  /** Its version is in an open contradiction: shown, never presented as settled. */
  conflicted: boolean;
  significance: number;
};

const ms = (t: string) => Date.parse(t);
const DAY = 86_400_000;
const textEq = (a: Pick<Snap, "title" | "content">, b: Pick<Snap, "title" | "content">) =>
  normalize(`${a.title ?? ""}\n${a.content ?? ""}`) === normalize(`${b.title ?? ""}\n${b.content ?? ""}`);
const snap = (v: EvoVersion): Snap => ({ versionId: v.id, title: v.title, content: v.content, validFrom: v.validFrom, validTo: v.validTo });

/**
 * A completed experience re-asserted as still true: an update with the same text,
 * starting exactly where an earlier, independently written period ended. It records "this happened
 * (and is over)", so the earlier end stays an ending and the re-assertion is not an active period.
 * A carry written by the same change (same record time) is not this pattern.
 */
export function isCompletedRestatement(prev: EvoVersion, cur: EvoVersion): boolean {
  return cur.changeType === "update" && prev.validTo !== null && ms(prev.validTo) === ms(cur.validFrom)
    && ms(prev.sysFrom) < ms(cur.sysFrom) && textEq(prev, cur);
}

/** Version ids that only re-assert a completed experience (see isCompletedRestatement). */
export function restatedIds(versions: EvoVersion[], sys: string): Set<string> {
  const byMemory = new Map<string, EvoVersion[]>();
  for (const v of versions) if (visibleAt(v, sys)) (byMemory.get(v.memoryId) ?? byMemory.set(v.memoryId, []).get(v.memoryId)!).push(v);
  const out = new Set<string>();
  for (const list of byMemory.values()) {
    list.sort((a, b) => ms(a.validFrom) - ms(b.validFrom) || a.versionNo - b.versionNo);
    for (let i = 1; i < list.length; i++) if (out.has(list[i - 1].id) ? textEq(list[i - 1], list[i]) : isCompletedRestatement(list[i - 1], list[i])) out.add(list[i].id);
  }
  return out;
}

export function visibleAt(v: EvoVersion, sys: string): boolean {
  const t = ms(sys);
  return !v.retracted && !v.redacted && ms(v.sysFrom) <= t && (v.sysTo === null || ms(v.sysTo) > t);
}

/** Domain of every memory: the owner's choice, else the rule over its latest visible text and linked kinds. */
export function domainsOf(input: EvoInput, sys = input.now): Map<string, LifeDomain> {
  const latest = new Map<string, EvoVersion>();
  for (const v of input.versions) {
    if (!visibleAt(v, sys)) continue;
    const cur = latest.get(v.memoryId);
    if (!cur || ms(v.validFrom) > ms(cur.validFrom)) latest.set(v.memoryId, v);
  }
  const linked = new Map<string, Set<MemoryKind>>();
  for (const l of input.links) {
    const a = input.memories.get(l.from);
    const b = input.memories.get(l.to);
    if (!a || !b) continue;
    (linked.get(l.from) ?? linked.set(l.from, new Set()).get(l.from)!).add(b.kind);
    (linked.get(l.to) ?? linked.set(l.to, new Set()).get(l.to)!).add(a.kind);
  }
  const out = new Map<string, LifeDomain>();
  for (const [id, m] of input.memories) {
    const v = latest.get(id);
    out.set(id, input.domainOverrides.get(id) ?? ruleDomain(m.kind, v?.title ?? null, v?.content ?? null, linked.get(id)));
  }
  return out;
}

function degrees(links: EvoLink[], sys: string): Map<string, number> {
  const d = new Map<string, number>();
  const t = ms(sys);
  for (const l of links) {
    if (ms(l.sysFrom) > t || (l.sysTo !== null && ms(l.sysTo) <= t)) continue;
    d.set(l.from, (d.get(l.from) ?? 0) + 1);
    d.set(l.to, (d.get(l.to) ?? 0) + 1);
  }
  return d;
}

const DOMAIN_WEIGHT: Record<LifeDomain, number> = {
  career: 3, education: 2.5, projects: 2.5, goals: 2.5, skills: 2.2, priorities: 2, values: 2, working_style: 1.6,
  interests: 1.5, preferences: 1.4, other: 0.8, people: 0.5,
};
const PHASE_WEIGHT = (e: Pick<EvoEvent, "phase" | "label">) =>
  e.phase !== "changed" ? 1 : e.label === "world_change" ? 1 : e.label === "status_change" ? 0.9 : 0.4;

/** A change that counts as personal evolution (not a correction, rewording or restatement). */
export function isEvolution(e: Pick<EvoEvent, "phase" | "label" | "domain">): boolean {
  if (!STORY_DOMAINS.has(e.domain)) return false;
  return e.phase !== "changed" || e.label === "world_change" || e.label === "status_change";
}

/**
 * Evolution events as known at `sysAt`. Per memory, the visible versions are laid out on valid time;
 * the first period is a beginning, a period that closes (with nothing after it, or a gap) is an
 * ending, and a boundary between two periods whose content differs is a change, labelled by
 * the owner's label for the version that starts it, else the rules. A boundary whose label is a
 * rewording or restatement is not an event (the same thing, said again).
 */
export function buildEvents(input: EvoInput, sysAt = input.now): EvoEvent[] {
  const domains = domainsOf(input, sysAt);
  const deg = degrees(input.links, sysAt);
  const firstKnown = new Map<string, string>();
  const byMemory = new Map<string, EvoVersion[]>();
  for (const v of input.versions) {
    if (ms(v.sysFrom) <= ms(sysAt)) {
      const k = firstKnown.get(v.memoryId);
      if (!k || ms(v.sysFrom) < ms(k)) firstKnown.set(v.memoryId, v.sysFrom);
    }
    if (!visibleAt(v, sysAt)) continue;
    (byMemory.get(v.memoryId) ?? byMemory.set(v.memoryId, []).get(v.memoryId)!).push(v);
  }
  // A carry re-asserts the same content as the version it superseded: a contradiction flagged on
  // the original still applies to its carried copies.
  const byId = new Map(input.versions.map((v) => [v.id, v]));
  const inConflict = (id: string): boolean => {
    for (let v = byId.get(id), guard = 0; v && guard < 1000; v = v.changeType === "carry" && v.supersedesId ? byId.get(v.supersedesId) : undefined, guard++) {
      if (input.openConflicts?.has(v.id)) return true;
    }
    return false;
  };
  // The version the author actually wrote behind a carried copy: its reason, its record time, the
  // owner's label on it and its version number are what an event shows and cites.
  const originOf = (v: EvoVersion): EvoVersion => {
    let o = v;
    for (let guard = 0; o.changeType === "carry" && o.supersedesId && byId.has(o.supersedesId) && guard < 1000; guard++) o = byId.get(o.supersedesId)!;
    return o;
  };
  const sn = (v: EvoVersion): Snap => ({ ...snap(v), versionId: originOf(v).id });
  const out: EvoEvent[] = [];
  const now = ms(input.now);
  for (const [memoryId, list] of byMemory) {
    const mem = input.memories.get(memoryId);
    if (!mem || mem.merged) continue;
    list.sort((a, b) => ms(a.validFrom) - ms(b.validFrom) || a.versionNo - b.versionNo);
    const domain = domains.get(memoryId) ?? "other";
    const known = firstKnown.get(memoryId) ?? list[0].sysFrom;
    const base = { memoryId, kind: mem.kind, domain, knownSince: known, ambiguous: false, correctedInRecord: false, conflicted: false };
    const push = (e0: Omit<EvoEvent, "significance" | "id">, magnitude = 0) => {
      const e = { ...e0, conflicted: inConflict(e0.versionId) };
      const significance = DOMAIN_WEIGHT[domain] * PHASE_WEIGHT(e) + 0.25 * Math.log1p(deg.get(memoryId) ?? 0)
        + 0.15 * Math.min(input.evidenceCount.get(e.versionId) ?? 0, 3) + 0.5 * magnitude;
      out.push({ ...e, id: `${memoryId}:${e.phase}:${e.at}`, significance });
    };

    const first = list[0];
    let completed = false;
    push({ ...base, phase: "began", label: "new_knowledge", labelMethod: "rule", rule: "first_period", at: first.validFrom, before: null, after: sn(first), versionId: originOf(first).id });

    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const cur = list[i];
      if (prev.validTo !== null && ms(prev.validTo) < ms(cur.validFrom)) {
        push({ ...base, phase: "ended", label: null, labelMethod: null, rule: "gap", at: prev.validTo, before: sn(prev), after: null, versionId: originOf(prev).id });
        push({ ...base, phase: "began", label: "new_knowledge", labelMethod: "rule", rule: "resumed", at: cur.validFrom, before: sn(prev), after: sn(cur), versionId: originOf(cur).id });
        continue;
      }
      if (completed && textEq(prev, cur)) continue;
      if (isCompletedRestatement(prev, cur)) {
        completed = true;
        push({ ...base, phase: "ended", label: null, labelMethod: null, rule: "completed", at: prev.validTo!, before: sn(prev), after: null, versionId: originOf(prev).id });
        continue;
      }
      if (textEq(prev, cur)) continue; // carry or restatement: nothing changed
      const src = originOf(cur);
      const asUpdate = { ...cur, reason: src.reason, changeType: (src.changeType === "correct" || src.changeType === "carry" ? "update" : src.changeType) as ChangeType };
      const rule: LabelResult = classifyTransition(prev, asUpdate);
      const ov = input.labelOverrides.get(src.id);
      const eff = effectiveLabel(rule, ov ? { label: ov.value, method: ov.method } : undefined)!;
      if (eff.label === "rewording" || eff.label === "restatement") continue;
      completed = false;
      const magnitude = 1 - jaccard(tokens(`${prev.title} ${prev.content}`), tokens(`${cur.title} ${cur.content}`));
      push(
        { ...base, phase: "changed", label: eff.label, labelMethod: eff.method, rule: eff.rule, ambiguous: eff.ambiguous, at: cur.validFrom,
          before: sn(prev), after: sn(cur), versionId: src.id, correctedInRecord: src.changeType === "correct" },
        magnitude,
      );
    }

    const last = list[list.length - 1];
    if (!completed && last.validTo !== null && ms(last.validTo) <= now) {
      push({ ...base, phase: "ended", label: null, labelMethod: null, rule: "period_closed", at: last.validTo, before: sn(last), after: null, versionId: originOf(last).id });
    }
  }
  return out.sort((a, b) => ms(a.at) - ms(b.at) || b.significance - a.significance);
}

// ── The record: changes that are NOT evolution ──────────────────────────────
export type RecordItem = {
  versionId: string; memoryId: string; kind: MemoryKind; domain: LifeDomain; title: string | null;
  label: ChangeLabel; method: "rule" | "ai" | "user"; rule: string; ambiguous: boolean; recordedAt: string; validFrom: string;
};

/** Every recorded change with its label (all clocks), newest record first. */
export function buildRecord(input: EvoInput): RecordItem[] {
  const byId = new Map(input.versions.map((v) => [v.id, v]));
  const domains = domainsOf(input);
  const out: RecordItem[] = [];
  for (const v of input.versions) {
    const mem = input.memories.get(v.memoryId);
    if (!mem || v.redacted) continue;
    // A change to a period that overlapped nothing has no superseded version: compare it with the
    // latest earlier period of the same memory as the brain held it just before the change.
    const sup = v.supersedesId
      ? byId.get(v.supersedesId) ?? null
      : v.changeType === "update"
        ? input.versions
            .filter((p) => p.memoryId === v.memoryId && p.id !== v.id && ms(p.sysFrom) < ms(v.sysFrom) && (p.sysTo === null || ms(p.sysTo) >= ms(v.sysFrom))
              && !p.retracted && ms(p.validFrom) < ms(v.validFrom))
            .sort((a, b) => ms(b.validFrom) - ms(a.validFrom))[0] ?? null
        : null;
    const ov = input.labelOverrides.get(v.id);
    const eff = effectiveLabel(labelVersion(v, sup), ov ? { label: ov.value, method: ov.method } : undefined);
    if (!eff) continue;
    out.push({ versionId: v.id, memoryId: v.memoryId, kind: mem.kind, domain: domains.get(v.memoryId) ?? "other", title: v.title,
      label: eff.label, method: eff.method, rule: eff.rule, ambiguous: eff.ambiguous, recordedAt: v.sysFrom, validFrom: v.validFrom });
  }
  return out.sort((a, b) => ms(b.recordedAt) - ms(a.recordedAt));
}

// ── Chapters ────────────────────────────────────────────────────────────────
export type Chapter = {
  index: number; start: string; end: string;
  events: EvoEvent[]; // evolution events in the chapter, in time order (a story reads forward)
  /** Story domains the owner has knowledge in, but nothing valid during this chapter. */
  unknownDomains: LifeDomain[];
  /** Early events separated from the rest by a long silence (≥ 2 years): told apart, before chapter 1. */
  prologue: boolean;
};

function floorTo(t: number, months: number): number {
  const d = new Date(t);
  const m = Math.floor(d.getUTCMonth() / months) * months;
  return Date.UTC(d.getUTCFullYear(), m, 1);
}
const addMonths = (t: number, n: number) => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
};

/**
 * Chapters cut on a calendar grid sized to the history (years beyond 3 years, halves beyond one,
 * else quarters); thin chapters (< 2 evolution events) merge into a neighbour; at most 8 chapters.
 */
export function buildChapters(input: EvoInput, events: EvoEvent[], sysAt = input.now): Chapter[] {
  const all = events.filter(isEvolution).sort((a, b) => ms(a.at) - ms(b.at));
  if (all.length < 2) return [];
  const now = ms(input.now);
  // A prologue: the events before the longest silence, when that silence is ≥ 2 years and they are few
  // (≤ 25%). Otherwise one old fact would stretch the grid and a single chapter would span the silence.
  let cut = 0;
  let gap = 0;
  for (let i = 1; i < all.length; i++) if (ms(all[i].at) - ms(all[i - 1].at) > gap) { gap = ms(all[i].at) - ms(all[i - 1].at); cut = i; }
  const hasPrologue = gap >= 2 * 365 * DAY && cut <= all.length * 0.25 && all.length - cut >= 2;
  const prologue = hasPrologue ? all.slice(0, cut) : [];
  const evo = hasPrologue ? all.slice(cut) : all;
  const start = Math.min(...evo.map((e) => ms(e.at)));
  const spanMonths = (now - start) / (30.44 * DAY);
  const step = spanMonths > 36 ? 12 : spanMonths > 12 ? 6 : 3;
  const cells: { s: number; e: number; ev: EvoEvent[] }[] = [];
  for (let s = floorTo(start, step); s <= now; s = addMonths(s, step)) cells.push({ s, e: addMonths(s, step), ev: [] });
  for (const e of evo) {
    const t = ms(e.at);
    const c = cells.find((x) => t >= x.s && t < x.e) ?? cells[cells.length - 1];
    c.ev.push(e);
  }
  const merge = (i: number, j: number) => {
    const [a, b] = i < j ? [i, j] : [j, i];
    cells[a] = { s: cells[a].s, e: cells[b].e, ev: [...cells[a].ev, ...cells[b].ev] };
    cells.splice(b, 1);
  };
  // Leading/trailing empty cells carry no story.
  while (cells.length > 1 && cells[0].ev.length === 0) cells.shift();
  while (cells.length > 1 && cells[cells.length - 1].ev.length === 0) { cells[cells.length - 2].e = cells[cells.length - 1].e; cells.pop(); }
  for (let guard = 0; guard < 200 && cells.length > 1; guard++) {
    const i = cells.findIndex((c) => c.ev.length < 2);
    if (i < 0) break;
    const left = i > 0 ? cells[i - 1].ev.length : Infinity;
    const right = i < cells.length - 1 ? cells[i + 1].ev.length : Infinity;
    merge(i, left <= right ? i - 1 : i + 1);
  }
  while (cells.length > 8) {
    let best = 0;
    for (let i = 1; i < cells.length - 1; i++) if (cells[i].ev.length + cells[i + 1].ev.length < cells[best].ev.length + cells[best + 1].ev.length) best = i;
    merge(best, best + 1);
  }
  cells[cells.length - 1].e = Math.max(cells[cells.length - 1].e, now);

  const domains = domainsOf(input, sysAt);
  const storyDomains = new Set([...domains.values()].filter((d) => STORY_DOMAINS.has(d)));
  const visible = input.versions.filter((v) => visibleAt(v, sysAt));
  if (prologue.length) {
    const pe = new Date(start);
    cells.unshift({ s: Date.UTC(new Date(ms(prologue[0].at)).getUTCFullYear(), 0, 1), e: Date.UTC(pe.getUTCFullYear(), pe.getUTCMonth(), 1), ev: prologue });
    cells[1].s = Math.min(cells[1].s, cells[0].e);
  }
  return cells.map((c, index) => {
    const covered = new Set<LifeDomain>();
    for (const v of visible) {
      const vs = ms(v.validFrom);
      const ve = v.validTo ? ms(v.validTo) : Infinity;
      if (vs < c.e && ve > c.s) covered.add(domains.get(v.memoryId) ?? "other");
    }
    return {
      index, start: new Date(c.s).toISOString(), end: new Date(Math.min(c.e, now)).toISOString(),
      events: [...c.ev].sort((a, b) => ms(a.at) - ms(b.at) || b.significance - a.significance),
      unknownDomains: [...storyDomains].filter((d) => !covered.has(d)),
      prologue: index === 0 && prologue.length > 0,
    };
  });
}

// ── Compare two periods ─────────────────────────────────────────────────────
export type Range = { start: string; end: string };
export type CompareMode = "now" | "then";
export type CompareItem = {
  memoryId: string; kind: MemoryKind; domain: LifeDomain;
  status: "continued" | "changed" | "began" | "ended";
  label: ChangeLabel | null; a: Snap | null; b: Snap | null;
  /** Projects and goals: the state named in the text in period B (else A), e.g. done or paused. */
  state: string | null;
};
export type DomainCompare = { domain: LifeDomain; items: CompareItem[]; unknownInA: boolean; unknownInB: boolean };
export type Comparison = { a: Range; b: Range; mode: CompareMode; domains: DomainCompare[]; insufficient: "a" | "b" | "both" | null };

function stateIn(list: EvoVersion[], r: Range): EvoVersion | null {
  const s = ms(r.start);
  const e = ms(r.end);
  let best: EvoVersion | null = null;
  for (const v of list) {
    const vs = ms(v.validFrom);
    const ve = v.validTo ? ms(v.validTo) : Infinity;
    if (vs < e && ve > s && (!best || vs > ms(best.validFrom))) best = v;
  }
  return best;
}

/**
 * Two periods on the valid-time axis. `now`: both read as the brain knows them now. `then`: each
 * period read as the brain knew it at the period's end (record time), so later corrections and late
 * knowledge do not leak into the earlier picture. A domain with nothing known in a period is
 * reported as unknown — never as absent.
 */
export function comparePeriods(input: EvoInput, a: Range, b: Range, mode: CompareMode = "now"): Comparison {
  const now = input.now;
  const sysA = mode === "then" && ms(a.end) < ms(now) ? a.end : now;
  const sysB = mode === "then" && ms(b.end) < ms(now) ? b.end : now;
  const domains = domainsOf(input);
  const group = (sys: string) => {
    const skip = restatedIds(input.versions, sys);
    const m = new Map<string, EvoVersion[]>();
    for (const v of input.versions) if (visibleAt(v, sys) && !skip.has(v.id)) (m.get(v.memoryId) ?? m.set(v.memoryId, []).get(v.memoryId)!).push(v);
    return m;
  };
  const ga = group(sysA);
  const gb = sysA === sysB ? ga : group(sysB);
  const ids = new Set([...ga.keys(), ...gb.keys()]);
  const byDomain = new Map<LifeDomain, CompareItem[]>();
  let anyA = false;
  let anyB = false;
  for (const id of ids) {
    const mem = input.memories.get(id);
    const domain = domains.get(id) ?? "other";
    if (!mem || mem.merged || !STORY_DOMAINS.has(domain)) continue;
    const va = stateIn(ga.get(id) ?? [], a);
    const vb = stateIn(gb.get(id) ?? [], b);
    if (!va && !vb) continue;
    anyA ||= Boolean(va);
    anyB ||= Boolean(vb);
    let status: CompareItem["status"];
    let label: ChangeLabel | null = null;
    if (va && vb) {
      if (va.id === vb.id || textEq(va, vb)) status = "continued";
      else {
        const ov = input.labelOverrides.get(vb.id);
        const eff = effectiveLabel(classifyTransition(va, { ...vb, changeType: "update" }), ov ? { label: ov.value, method: ov.method } : undefined)!;
        label = eff.label;
        status = eff.label === "rewording" || eff.label === "restatement" || eff.label === "elaboration" ? "continued" : "changed";
      }
    } else status = vb ? "began" : "ended";
    (byDomain.get(domain) ?? byDomain.set(domain, []).get(domain)!).push({
      memoryId: id, kind: mem.kind, domain, status, label, a: va ? snap(va) : null, b: vb ? snap(vb) : null,
      state: mem.kind === "project" || mem.kind === "goal" ? stateOf(`${(vb ?? va)!.title ?? ""} ${(vb ?? va)!.content ?? ""}`) : null,
    });
  }
  const order: CompareItem["status"][] = ["changed", "began", "ended", "continued"];
  const domainsOut: DomainCompare[] = [...byDomain.entries()].map(([domain, items]) => ({
    domain,
    items: items.sort((x, y) => order.indexOf(x.status) - order.indexOf(y.status)),
    unknownInA: !items.some((i) => i.a),
    unknownInB: !items.some((i) => i.b),
  }));
  domainsOut.sort((x, y) => DOMAIN_WEIGHT[y.domain] - DOMAIN_WEIGHT[x.domain]);
  return { a, b, mode, domains: domainsOut, insufficient: !anyA && !anyB ? "both" : !anyA ? "a" : !anyB ? "b" : null };
}

// ── Insights (code finds them; each carries the ids it rests on) ───────────
export type Insight =
  | { type: "persistent_goal"; memoryId: string; since: string; basis: string[] }
  | { type: "changed_goal"; memoryId: string; at: string; basis: string[] }
  | { type: "skill_across_projects"; skillId: string; projectIds: string[]; basis: string[] }
  | { type: "transition_period"; chapter: number; count: number; basis: string[] }
  | { type: "domain_trend"; domain: LifeDomain; began: number; changed: number; ended: number; stable: number; basis: string[] };

export function buildInsights(input: EvoInput, events: EvoEvent[], chapters: Chapter[]): Insight[] {
  const out: Insight[] = [];
  const now = ms(input.now);
  const byMemory = new Map<string, EvoEvent[]>();
  for (const e of events) (byMemory.get(e.memoryId) ?? byMemory.set(e.memoryId, []).get(e.memoryId)!).push(e);

  for (const [id, evs] of byMemory) {
    if (evs[0].domain !== "goals") continue;
    const began = evs.find((e) => e.phase === "began");
    const changes = evs.filter((e) => e.phase === "changed" && (e.label === "world_change" || e.label === "status_change"));
    const ended = evs.some((e) => e.phase === "ended");
    if (began && !ended && changes.length === 0 && now - ms(began.at) >= 365 * DAY) {
      out.push({ type: "persistent_goal", memoryId: id, since: began.at, basis: evs.map((e) => e.versionId) });
    }
    for (const c of changes) out.push({ type: "changed_goal", memoryId: id, at: c.at, basis: [c.before?.versionId, c.versionId].filter((x): x is string => Boolean(x)) });
    if (ended) {
      const end = evs.find((e) => e.phase === "ended")!;
      out.push({ type: "changed_goal", memoryId: id, at: end.at, basis: [end.versionId] });
    }
  }

  // Skills carried across projects: requires_skill links (current record) from ≥ 2 distinct projects.
  const t = now;
  const began = new Map(events.filter((e) => e.phase === "began").map((e) => [e.memoryId, e]));
  const bySkill = new Map<string, Set<string>>();
  for (const l of input.links) {
    if (l.relation !== "requires_skill" || ms(l.sysFrom) > t || (l.sysTo !== null && ms(l.sysTo) <= t)) continue;
    const from = input.memories.get(l.from);
    const to = input.memories.get(l.to);
    const [project, skill] = from?.kind === "project" && to?.kind === "skill" ? [l.from, l.to] : to?.kind === "project" && from?.kind === "skill" ? [l.to, l.from] : [null, null];
    if (!project || !skill) continue;
    (bySkill.get(skill) ?? bySkill.set(skill, new Set()).get(skill)!).add(project);
  }
  for (const [skillId, projects] of bySkill) {
    if (projects.size < 2) continue;
    const ordered = [...projects].sort((x, y) => ms(began.get(x)?.at ?? input.now) - ms(began.get(y)?.at ?? input.now));
    const basis = [began.get(skillId)?.versionId, ...ordered.map((p) => began.get(p)?.versionId)].filter((x): x is string => Boolean(x));
    out.push({ type: "skill_across_projects", skillId, projectIds: ordered, basis });
  }

  // Transition periods: chapters clearly denser in evolution than the others.
  if (chapters.length >= 3) {
    const counts = chapters.map((c) => c.events.length).sort((a, b) => a - b);
    const median = counts[Math.floor(counts.length / 2)];
    for (const c of chapters) if (c.events.length >= 3 && c.events.length >= 1.5 * median && c.events.length > median) {
      out.push({ type: "transition_period", chapter: c.index, count: c.events.length, basis: c.events.slice(0, 6).map((e) => e.versionId) });
    }
  }

  // Trends per domain: what began, changed, ended, and what stayed (≥ 1 year, no change).
  const perDomain = new Map<LifeDomain, { began: number; changed: number; ended: number; stable: number; basis: string[] }>();
  for (const [, evs] of byMemory) {
    const d = evs[0].domain;
    if (!STORY_DOMAINS.has(d)) continue;
    const acc = perDomain.get(d) ?? { began: 0, changed: 0, ended: 0, stable: 0, basis: [] };
    const ch = evs.filter((e) => e.phase === "changed" && isEvolution(e)).length;
    const b = evs.find((e) => e.phase === "began");
    acc.began += evs.filter((e) => e.phase === "began").length;
    acc.changed += ch;
    acc.ended += evs.filter((e) => e.phase === "ended").length;
    if (b && ch === 0 && !evs.some((e) => e.phase === "ended") && now - ms(b.at) >= 365 * DAY) acc.stable++;
    acc.basis.push(...evs.slice(0, 2).map((e) => e.versionId));
    perDomain.set(d, acc);
  }
  for (const [domain, v] of perDomain) {
    if (v.began + v.changed + v.ended < 2) continue;
    out.push({ type: "domain_trend", domain, began: v.began, changed: v.changed, ended: v.ended, stable: v.stable, basis: v.basis.slice(0, 8) });
  }
  return out;
}

// ── The short narrative, composed by code (no model; cannot invent) ─────────
export type Summary = {
  start: string | null; count: number; domains: LifeDomain[];
  /** The strongest settled changes, one per memory (its latest), with how many settled changes it had; in time order. */
  strongest: { event: EvoEvent; times: number }[]; steady: string[]; corrections: number;
  /** Evolution events that are not settled: a possible change (rules unsure) or an open contradiction. */
  unsettled: number;
};

/**
 * Facts for the narrative at the top of «تحوّلاتي»: the span, the number of evolution events, the
 * domains they touched most, the strongest real changes, what stayed steady for over a year, and how
 * many record corrections were kept out of the story. Every item points back to an event or memory.
 */
export function summarize(events: EvoEvent[], insights: Insight[], record: RecordItem[]): Summary {
  const evo = events.filter(isEvolution);
  const perDomain = new Map<LifeDomain, number>();
  for (const e of evo) perDomain.set(e.domain, (perDomain.get(e.domain) ?? 0) + 1);
  const domains = [...perDomain.entries()].sort((a, b) => b[1] - a[1] || DOMAIN_WEIGHT[b[0]] - DOMAIN_WEIGHT[a[0]]).slice(0, 3).map(([d]) => d);
  const settled = (e: EvoEvent) => !e.ambiguous && !e.conflicted;
  const changes = evo.filter((e) => e.phase === "changed" && settled(e));
  const perMemory = new Map<string, { event: EvoEvent; times: number; weight: number }>();
  for (const e of changes) {
    const cur = perMemory.get(e.memoryId);
    perMemory.set(e.memoryId, {
      event: !cur || ms(e.at) > ms(cur.event.at) ? e : cur.event,
      times: (cur?.times ?? 0) + 1,
      weight: Math.max(cur?.weight ?? 0, e.significance),
    });
  }
  const strongest = [...perMemory.values()].sort((a, b) => b.weight + 0.5 * b.times - (a.weight + 0.5 * a.times)).slice(0, 3)
    .sort((a, b) => ms(a.event.at) - ms(b.event.at)).map(({ event, times }) => ({ event, times }));
  const steady = insights.filter((i) => i.type === "persistent_goal").map((i) => (i as { memoryId: string }).memoryId).slice(0, 2);
  return {
    start: evo.length ? evo.reduce((m, e) => (ms(e.at) < ms(m) ? e.at : m), evo[0].at) : null,
    count: evo.length, domains, strongest, steady,
    corrections: record.filter((r) => r.label === "correction").length,
    unsettled: evo.filter((e) => !settled(e)).length,
  };
}
