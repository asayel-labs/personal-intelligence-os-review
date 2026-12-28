// Knowledge Blind Spots — the engine. Pure and deterministic: no model, no I/O, no write.
// Detectors find what is missing, outdated, uncertain or unconnected; a floor keeps out what would not
// change anything; the rest is ordered by what the answer affects; the owner's earlier decisions
// silence what was already settled. Same knowledge + same day = same questions, at no cost.
import type { MemoryKind, RelationType } from "../supabase/types.ts";
import { domainsOf, restatedIds, type EvoLink, type EvoVersion } from "../evolution/model.ts";
import { stateOf } from "../evolution/labels.ts";
import { coverage, mentions, normalize, tokens } from "../evolution/text.ts";
import { standing, statedDates, utcDay } from "../ai/dates.ts";
import type { Demand, Gap, GapDecision, GapInput, GapType, Item } from "./types.ts";

export const LIMITS = { visible: 3, cooldownDays: 30, demands: 40 } as const;

const DAY = 86_400_000;
const ms = (t: string) => Date.parse(t);

/** Days after which an item of this kind is worth confirming; kinds not listed never expire. */
const FRESH_DAYS: Partial<Record<MemoryKind, number>> = { project: 75, plan: 90, goal: 180, preference: 270, skill: 540 };
const PAUSED_DAYS = 365; // a pause is a state the owner chose: not a reason to ask soon
const ROLE_DAYS = 365; // current job or studies, stated as a fact
const WAIT_DAYS = { open_decision: 14, uncertain: 45, unserved_goal: 7, upstream: 1 } as const;

const AI_ORIGINS = new Set(["inbox", "onboarding", "dream", "serendipity", "assistant"]);
const UNSURE = new Set(["assumption", "belief", "question", "inference"]);
const DATED: ReadonlySet<MemoryKind> = new Set(["goal", "plan", "decision", "project", "fact"]);
const DEPENDS: ReadonlySet<RelationType> = new Set(["depends_on", "part_of", "advances_goal"]);
/** Two items that describe one matter: a question about one settles the other. */
const SAME_MATTER: ReadonlySet<RelationType> = new Set(["part_of", "supports"]);
const EVENTS_OF_MATTER: ReadonlySet<GapType> = new Set(["deadline_passed", "ended", "asked", "upstream_changed"]);
// A one-time event stays true: "graduated", "moved" are never asked about again.
const EVENT_WORDS = ["تخرجت", "انتقلت", "حصلت", "حضرت", "سافرت", "graduated", "moved", "attended"];
// Private life is never the subject of a question, whatever the rules find.
const SENSITIVE = ["حساسيه", "ضغط الدم", "مرض", "دواء", "ادويه", "علاج", "صحتي", "صحيه", "طبيب", "حمل", "زواج", "طلاق", "خطوبه", "عقيده", "ديني", "مذهب",
  "allerg", "illness", "disease", "medic", "health", "pregnan", "marriage", "divorce", "relig"];
const ASKING = new Set(["هل", "كم", "متي", "اين", "كيف", "لماذا", "ماذا", "ماهي", "اي", "افضل", "رايي", "what", "when", "where", "how", "why", "who", "which", "did", "do", "does", "much", "many"]);

const KINDS_OF_QUESTION = new Set(["هل", "كم", "متي", "اين", "كيف", "لماذا", "when", "where", "how", "why", "who", "did", "does"]);
/** One form for a word and its close relatives ("تكلفة"، "ستكلف"); used only to compare two questions. */
const core = (w: string) => w.replace(/^س(?=[تينا]..)/u, "").replace(/(?<=...)(ها|ات|ه|ي)$/u, "");

/** Words any item may hold: sharing one of them does not make two texts about the same thing. */
const GENERIC = new Set(["معلومه", "معلومات", "تفاصيل", "توجد", "يوجد", "توضح", "يوضح", "مشروع", "مشاريع", "مشروعات", "هدف", "اهداف", "قرار", "قرارات", "خطه", "خطط", "عمل", "اعمال", "سبب", "اسباب",
  "حالي", "حاليه", "جديد", "جديده", "شخصي", "شخصيه", "مهني", "مهنيه", "تعلم", "تطوير", "تنفيذ", "information", "details", "project", "projects", "goal", "goals", "decision", "decisions", "plan", "plans", "work", "current", "new"]);

const textOf = (i: Pick<Item, "title" | "content">) => `${i.title}\n${i.content}`;
const words = (s: string) => tokens(s).filter((w) => !ASKING.has(w));
const shared = (a: string[], b: string[]) => { const B = new Set(b); return new Set(a.filter((w) => B.has(w))).size; };

/** The same question in other words: most of the shorter one is in the longer one. */
export function sameQuestion(a: string, b: string): boolean {
  const [ka, kb] = [a, b].map((q) => tokens(q).filter((w) => KINDS_OF_QUESTION.has(w)));
  if (ka.length && kb.length && !ka.some((w) => kb.includes(w))) return false; // "how much" is not "when"
  const [short, long] = [words(a).map(core), words(b).map(core)].sort((x, y) => new Set(x).size - new Set(y).size);
  return shared(short, long) >= 2 && coverage(short, long) >= 0.6;
}

type World = {
  now: string; day: string;
  items: Map<string, Item>;
  /** Links in force now between current items. */
  links: EvoLink[];
  near: Map<string, Set<string>>;
  /** Pairs joined by a relation that says how, not only "relates to". */
  firm: Set<string>;
  matter: Map<string, Set<string>>;
  live: Set<string>;
  conflicted: Set<string>;
  versions: Map<string, EvoVersion[]>;
  input: GapInput;
};

const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const add = (m: Map<string, Set<string>>, a: string, b: string) => { (m.get(a) ?? m.set(a, new Set()).get(a)!).add(b); };

function build(input: GapInput): World {
  const now = ms(input.now);
  const domains = domainsOf(input);
  const restated = restatedIds(input.versions, input.now);
  const versions = new Map<string, EvoVersion[]>();
  for (const v of input.versions) (versions.get(v.memoryId) ?? versions.set(v.memoryId, []).get(v.memoryId)!).push(v);

  const items = new Map<string, Item>();
  const finished = new Set<string>();
  for (const [memoryId, list] of versions) {
    const m = input.memories.get(memoryId);
    if (!m || m.merged) continue;
    const today = list
      .filter((v) => v.sysTo === null && !v.retracted && !v.redacted && v.title && ms(v.validFrom) <= now && (v.validTo === null || ms(v.validTo) > now))
      .sort((a, b) => ms(b.validFrom) - ms(a.validFrom))[0];
    if (!today) continue;
    items.set(memoryId, toItem(today, m.kind, domains.get(memoryId) ?? "other", list));
    if (restated.has(today.id)) finished.add(memoryId);
  }
  const inForce = input.links.filter((l) =>
    l.sysTo === null && ms(l.validFrom) <= now && (l.validTo === null || ms(l.validTo) > now) && items.has(l.from) && items.has(l.to) && l.from !== l.to);
  const near = new Map<string, Set<string>>();
  const matter = new Map<string, Set<string>>();
  for (const l of inForce) {
    add(near, l.from, l.to); add(near, l.to, l.from);
    if (SAME_MATTER.has(l.relation)) { add(matter, l.from, l.to); add(matter, l.to, l.from); }
  }
  const firm = new Set(inForce.filter((l) => l.relation !== "relates_to").map((l) => pair(l.from, l.to)));
  const live = new Set([...items.values()]
    .filter((i) => (i.kind === "goal" || i.kind === "project") && i.state !== "done" && i.state !== "cancelled" && !finished.has(i.memoryId))
    .map((i) => i.memoryId));
  const conflicted = new Set([...items.values()].filter((i) => input.openConflicts?.has(i.versionId)).map((i) => i.memoryId));
  for (const id of finished) items.get(id)!.state = "done";
  return { now: input.now, day: utcDay(input.now), items, links: inForce, near, firm, matter, live, conflicted, versions, input };
}

function toItem(v: EvoVersion, kind: MemoryKind, domain: Item["domain"], all: EvoVersion[]): Item {
  const authored = all.filter((x) => x.changeType !== "carry" && !x.retracted).map((x) => x.sysFrom).sort((a, b) => ms(b) - ms(a))[0] ?? v.sysFrom;
  return {
    memoryId: v.memoryId, versionId: v.id, versionNo: Math.max(...all.map((x) => x.versionNo)), kind, domain, epistemic: v.epistemic ?? "fact",
    title: v.title ?? "", content: v.content ?? "", validFrom: v.validFrom, validTo: v.validTo, touchedAt: authored,
    state: stateOf(`${v.title ?? ""}\n${v.content ?? ""}`),
  };
}

const age = (w: World, i: Item) => (ms(w.now) - ms(i.touchedAt)) / DAY;
const closed = (i: Item) => i.state === "done" || i.state === "cancelled";
const isRole = (i: Item) => i.kind === "fact" && (i.domain === "career" || i.domain === "education") && !mentions(normalize(textOf(i)), EVENT_WORDS);

/**
 * Live goals and projects within two links, nearest first (the item itself excluded). A shared person
 * or skill does not carry relevance: two projects using one tool do not affect each other. Nor do two loose
 * "relates to" links in a row: the second link must say how.
 */
function affected(w: World, id: string): { ref: string; hop: 1 | 2 }[] {
  const one = [...(w.near.get(id) ?? [])];
  const seen = new Set([id, ...one]);
  const out: { ref: string; hop: 1 | 2 }[] = one.filter((x) => w.live.has(x)).map((ref) => ({ ref, hop: 1 }));
  for (const mid of one) {
    const k = w.items.get(mid)!.kind;
    if (k === "person" || k === "skill") continue;
    for (const ref of w.near.get(mid) ?? []) if (!seen.has(ref) && w.live.has(ref) && (w.firm.has(pair(id, mid)) || w.firm.has(pair(mid, ref)))) { seen.add(ref); out.push({ ref, hop: 2 }); }
  }
  return out;
}

type Found = Pick<Gap, "type" | "item"> & Partial<Pick<Gap, "other" | "date" | "demand" | "basis">> & { slot?: string; /** How far past its time, as a ratio. */ overdue?: number };

// ── Detectors ────────────────────────────────────────────────────────────────

/** A written date has passed and nothing recorded since says what happened. */
function deadlinePassed(w: World): Found[] {
  return [...w.items.values()].flatMap((i): Found[] => {
    if (!DATED.has(i.kind) || closed(i)) return [];
    const dates = statedDates([i.title, i.content]);
    const date = dates.at(-1); // the last date written: an earlier one may be only a step on the way
    if (!date || standing(date, w.day) !== "passed" || utcDay(i.touchedAt) >= date) return [];
    const settled = [...(w.matter.get(i.memoryId) ?? [])].some((n) => utcDay(w.items.get(n)!.touchedAt) > date);
    if (settled) return [];
    const days = (ms(w.day) - ms(date.length === 7 ? `${date}-28` : date)) / DAY;
    return [{ type: "deadline_passed", item: i, date, slot: date, overdue: 1 + Math.max(0, days) / 30 }];
  });
}

/** A period was given an end, the end has passed, and nothing follows it. */
function ended(w: World): Found[] {
  const domains = domainsOf(w.input);
  const out: Found[] = [];
  for (const [memoryId, list] of w.versions) {
    const m = w.input.memories.get(memoryId);
    if (!m || m.merged || w.items.has(memoryId) || !DATED.has(m.kind)) continue;
    const current = list.filter((v) => v.sysTo === null);
    if (current.some((v) => v.retracted)) continue; // withdrawn on purpose
    const last = current.filter((v) => !v.redacted && v.title && v.validTo && ms(v.validTo) <= ms(w.now)).sort((a, b) => ms(b.validTo!) - ms(a.validTo!))[0];
    if (!last || ms(w.now) - ms(last.validTo!) > 365 * DAY || current.some((v) => ms(v.validFrom) >= ms(last.validTo!))) continue;
    const item = toItem(last, m.kind, domains.get(memoryId) ?? "other", list);
    if (closed(item) || (item.kind === "fact" && !isRole(item))) continue;
    out.push({ type: "ended", item, date: utcDay(last.validTo!), slot: utcDay(last.validTo!), overdue: 1 });
  }
  return out;
}

function openDecision(w: World): Found[] {
  return [...w.items.values()]
    .filter((i) => i.kind === "decision" && i.epistemic === "question" && age(w, i) >= WAIT_DAYS.open_decision)
    .map((item) => ({ type: "open_decision", item, overdue: age(w, item) / 30 }));
}

function uncertain(w: World): Found[] {
  return [...w.items.values()]
    .filter((i) => UNSURE.has(i.epistemic) && ["fact", "belief", "plan", "goal", "project", "memory"].includes(i.kind) && age(w, i) >= WAIT_DAYS.uncertain && !w.conflicted.has(i.memoryId))
    .map((item) => ({ type: "uncertain", item, overdue: age(w, item) / WAIT_DAYS.uncertain }));
}

/** Written by the AI (and approved) but nothing shows where it came from. What the owner wrote needs no proof. */
function noBasis(w: World): Found[] {
  return [...w.items.values()].flatMap((i): Found[] => {
    const list = w.versions.get(i.memoryId)!;
    const cur = list.find((v) => v.id === i.versionId)!;
    if (!AI_ORIGINS.has(cur.origin ?? "user") || i.kind === "document") return [];
    const same = list.filter((v) => v.title === cur.title && v.content === cur.content); // a carried copy keeps the evidence of the version it copies
    const cited = same.some((v) => (w.input.evidenceCount.get(v.id) ?? 0) > 0);
    return cited || (cur.hasSource && !cur.sourceDeleted) ? [] : [{ type: "no_basis", item: i }];
  });
}

function freshFor(i: Item): number | null {
  if (closed(i)) return null;
  if (i.state === "paused" && (i.kind === "project" || i.kind === "goal")) return PAUSED_DAYS;
  return isRole(i) ? ROLE_DAYS : (FRESH_DAYS[i.kind] ?? null);
}

function stale(w: World): Found[] {
  return [...w.items.values()].flatMap((item): Found[] => {
    const limit = freshFor(item);
    if (limit === null || age(w, item) < limit || w.conflicted.has(item.memoryId)) return [];
    // A deadline still ahead says when it will matter; asking earlier adds nothing.
    if (statedDates([item.title, item.content]).some((d) => standing(d, w.day) === "ahead") && item.kind !== "project") return [];
    return [{ type: "stale", item, overdue: age(w, item) / limit }];
  });
}

/** Something this item rests on really changed after the item was last written. */
function upstreamChanged(w: World): Found[] {
  return w.links.flatMap((l): Found[] => {
    const item = w.items.get(l.from)!;
    const other = w.items.get(l.to)!;
    if (!DEPENDS.has(l.relation) || !["plan", "decision", "goal", "fact", "belief", "project"].includes(item.kind) || other.kind === "skill" || other.kind === "person") return [];
    // A detail inside a project ("member of the lab") does not go wrong because the project moved on.
    if (l.relation === "part_of" && item.kind !== "plan" && item.kind !== "decision") return [];
    if (closed(item) || w.conflicted.has(item.memoryId) || ms(other.touchedAt) - ms(item.touchedAt) < WAIT_DAYS.upstream * DAY) return [];
    const last = w.versions.get(other.memoryId)!.find((v) => v.changeType === "update" && v.sysFrom === other.touchedAt);
    const prev = last && w.versions.get(other.memoryId)!.find((v) => v.id === last.supersedesId);
    if (!last || !prev || normalize(`${prev.title} ${prev.content}`) === normalize(`${last.title} ${last.content}`)) return [];
    return [{ type: "upstream_changed", item, other, basis: [item, other], slot: other.versionId, overdue: 1 }];
  });
}

/** An unconnected item and another whose name one of them writes: probably one relation, never recorded. */
function missingLink(w: World): Found[] {
  const names = [...w.items.values()].filter((i) => ["person", "project", "goal", "decision"].includes(i.kind)).map((i) => {
    const full = normalize(i.title);
    return { item: i, name: i.kind === "person" ? full.split(" ")[0] : full };
  }).filter((n) => n.name.length >= 3 && (n.item.kind === "person" || n.name.includes(" ")));
  const out: Found[] = [];
  const done = new Set<string>();
  for (const a of w.items.values()) {
    const text = ` ${normalize(textOf(a))} `;
    for (const { item: b, name } of names) {
      if (a.memoryId === b.memoryId || (a.kind === "person" && b.kind === "person")) continue;
      const lone = !w.near.has(a.memoryId) ? a : !w.near.has(b.memoryId) ? b : null;
      if (!lone || done.has(lone.memoryId) || !["", "و", "ب", "ل", "ف", "ك"].some((p) => text.includes(` ${p}${name} `))) continue;
      const other = lone === a ? b : a;
      done.add(lone.memoryId);
      out.push({ type: "missing_link", item: lone, other, basis: [a, b], slot: other.memoryId });
    }
  }
  return out;
}

/** A goal nothing works towards: no project, plan or decision beside it. */
function unservedGoal(w: World): Found[] {
  return [...w.items.values()]
    .filter((i) => i.kind === "goal" && w.live.has(i.memoryId) && i.state !== "paused" && age(w, i) >= WAIT_DAYS.unserved_goal
      && ![...(w.near.get(i.memoryId) ?? [])].some((n) => ["project", "plan", "decision"].includes(w.items.get(n)!.kind)))
    .map((item) => ({ type: "unserved_goal", item }));
}

function noGoal(w: World): Found[] {
  const had = [...w.input.memories.values()].some((m) => m.kind === "goal");
  const has = [...w.items.values()].some((i) => i.kind === "goal" && w.live.has(i.memoryId));
  return had && !has ? [{ type: "no_goal", item: null }] : [];
}

/**
 * What a question (or a missing part) was about: the item its words match best. Being cited in the same
 * answer is not enough: an answer about delays may cite the goal of learning English, and a question
 * that joined the two made no sense. A cited item must share a word that says something; the one exception
 * is the decision a council session was held for.
 */
function anchorOf(w: World, d: Demand): Item | null {
  const q = words(d.text);
  const telling = [...new Set(q.map(core))].filter((x) => !GENERIC.has(x));
  const score = (i: Item) => {
    const n = shared(q, tokens(textOf(i)));
    return n >= 2 ? n / Math.max(1, new Set(q).size) : 0;
  };
  const says = (i: Item) => shared(telling, tokens(textOf(i)).map(core).filter((x) => !GENERIC.has(x)));
  const best = (list: Item[]) => list.map((i) => ({ i, s: score(i), n: says(i) })).filter((x) => x.n > 0).sort((a, b) => b.s - a.s || b.n - a.n || b.i.touchedAt.localeCompare(a.i.touchedAt))[0];
  const text = best([...w.items.values()].filter((i) => i.kind !== "document"));
  if (text && text.s >= 0.5) return text.i;
  const pool = d.cites.map((id) => w.items.get(id)).filter((i): i is Item => Boolean(i));
  return best(pool)?.i ?? (d.source === "council" && pool.length === 1 ? pool[0] : null);
}

/** The assistant or the council needed this and did not have it. Asked twice in other words = one question. */
function asked(w: World): Found[] {
  const kept: { d: Demand; times: number; item: Item }[] = [];
  for (const d of [...w.input.demands].sort((a, b) => ms(b.at) - ms(a.at)).slice(0, LIMITS.demands)) {
    const item = anchorOf(w, d);
    if (!item) continue;
    const twin = kept.find((k) => sameQuestion(k.d.text, d.text));
    if (twin) { twin.times++; continue; }
    // Something was recorded on this very matter since: the question may be answered already.
    const matter = [item.memoryId, ...(w.matter.get(item.memoryId) ?? [])];
    if (matter.some((id) => ms(w.items.get(id)!.touchedAt) > ms(d.at))) continue;
    const q = words(d.text);
    if ([...w.items.values()].some((i) => ms(i.touchedAt) > ms(d.at) && shared(q, tokens(textOf(i))) >= 2 && coverage(q, tokens(textOf(i))) >= 0.6)) continue;
    kept.push({ d, times: 1, item });
  }
  return kept.map(({ d, times, item }) => ({ type: "asked", item, demand: { ...d, times }, slot: d.id, overdue: times }));
}

// ── Order, floor, and what is already settled ────────────────────────────────

const URGENT: ReadonlySet<GapType> = new Set(["deadline_passed", "open_decision", "asked", "ended"]);
/** Answerable with one tap. */
const EASY: ReadonlySet<GapType> = new Set(["deadline_passed", "stale", "uncertain", "no_basis", "missing_link", "upstream_changed"]);

/** A question left without an answer comes before a part missing from an answer that was given. */
export const isQuestion = (text: string) => /[؟?]\s*$/u.test(text);

type Ranked = { gap: Gap; rank: number[] };

function assess(w: World, f: Found): Ranked | null {
  const { item } = f;
  if (item && mentions(normalize([textOf(item), f.demand?.text ?? ""].join(" ")), SENSITIVE)) return null;
  const reach = item ? affected(w, item.memoryId) : [];
  if (f.type === "missing_link" && f.other) {
    for (const r of [...(w.live.has(f.other.memoryId) ? [{ ref: f.other.memoryId, hop: 1 as const }] : []), ...affected(w, f.other.memoryId)]) {
      if (r.ref !== item!.memoryId && !reach.some((x) => x.ref === r.ref)) reach.push(r);
    }
  }
  const self = item !== null && (w.live.has(item.memoryId) || (item.kind === "decision" && item.epistemic === "question"));
  const role = item !== null && isRole(item) && (f.type === "stale" || f.type === "ended");
  // The floor: an answer that reaches no live goal or project, and is not itself one, is not worth asking for.
  if (item && !self && !role && reach.length === 0) return null;
  const weight = (self ? 2 : 0) + reach.reduce((n, r) => n + (r.hop === 1 ? 2 : 1), 0);
  const gap: Gap = {
    fingerprint: `${f.type}:${item?.memoryId ?? "-"}:${f.slot ?? "-"}`,
    type: f.type, item, other: f.other ?? null, date: f.date ?? null, demand: f.demand ?? null,
    affects: reach.slice(0, 3).map((r) => ({ memoryId: r.ref, title: w.items.get(r.ref)!.title })),
    basis: f.basis ?? (item ? [item] : []),
  };
  return {
    gap,
    // Internal order only; never shown as a number. Decided in this order: something is waiting on it,
    // how much it affects, the owner asked, how late it is, how easy it is to answer.
    rank: [f.demand && !isQuestion(f.demand.text) ? 0.5 : URGENT.has(f.type) ? 1 : 0, weight, f.demand?.times ?? 0, Math.min(f.overdue ?? 0, 5), EASY.has(f.type) ? 1 : 0, item ? ms(item.touchedAt) : 0],
  };
}

const byRank = (a: Ranked, b: Ranked) => {
  for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return b.rank[i] - a.rank[i];
  return a.gap.fingerprint.localeCompare(b.gap.fingerprint);
};

/** True when an earlier decision of the owner settles this question. */
function settled(w: World, g: Gap, decisions: GapDecision[]): boolean {
  const id = g.item?.memoryId ?? null;
  const now = ms(w.now);
  return decisions.some((d) => {
    const sameItem = d.memoryId !== null && d.memoryId === id;
    const same = d.fingerprint === g.fingerprint || (g.demand !== null && d.type === "asked" && d.question !== null && sameQuestion(d.question, g.demand.text));
    const recent = now - ms(d.decidedAt) < LIMITS.cooldownDays * DAY;
    switch (d.status) {
      case "not_important": return sameItem || same; // the item is muted for good
      case "premise_rejected": return same || (sameItem && d.versionId === g.item?.versionId);
      case "snoozed": {
        if (!same) return false;
        if (d.snoozeUntil !== null && ms(d.snoozeUntil) > now) return true;
        // A date the owner picked is kept once; put off again, it returns only if the item changed since.
        return d.snoozeCount > 1 && !(g.item && ms(g.item.touchedAt) > ms(d.decidedAt));
      }
      case "dismissed": return same || (sameItem && recent);
      case "answered": {
        if (same && (g.type !== "stale" || d.versionId === g.item?.versionId)) return true;
        if (!recent) return false;
        // Nor "does it still hold after the change?" when the change is the answer just given.
        if (d.memoryId !== null && g.type === "upstream_changed" && g.other?.memoryId === d.memoryId) return true;
        return sameItem || (d.memoryId !== null && id !== null && EVENTS_OF_MATTER.has(d.type) && EVENTS_OF_MATTER.has(g.type) && Boolean(w.matter.get(id)?.has(d.memoryId)));
      }
    }
  });
}

export type GapResult = { questions: Gap[]; /** Found but held back by the cap. */ waiting: number };

/** Every question worth asking, in order. The screen shows the first `LIMITS.visible`. */
export function findGaps(input: GapInput): Gap[] {
  const w = build(input);
  const ranked = [deadlinePassed, ended, openDecision, asked, upstreamChanged, uncertain, noBasis, stale, missingLink, unservedGoal, noGoal]
    .flatMap((detect) => detect(w))
    .map((f) => assess(w, f))
    .filter((r): r is Ranked => r !== null && !settled(w, r.gap, input.decisions))
    .sort(byRank);
  const out: Gap[] = [];
  for (const { gap: g } of ranked) {
    const id = g.item?.memoryId;
    if (id && out.some((o) => o.item?.memoryId === id)) continue; // one question per item
    if (id && EVENTS_OF_MATTER.has(g.type) && out.some((o) => EVENTS_OF_MATTER.has(o.type) && o.item && w.matter.get(id)?.has(o.item.memoryId))) continue; // one per matter
    out.push(g);
  }
  return out;
}

/** Live projects and plans an unserved goal could be tied to; `near`: something says they belong together (a link, or words that mean something). */
export function linkTargets(input: GapInput, exclude: string): { item: Item; near: boolean }[] {
  const w = build(input);
  const goal = w.items.get(exclude);
  const own = goal ? tokens(textOf(goal)).filter((x) => !GENERIC.has(x)) : [];
  const near = (i: Item) => (w.near.get(exclude)?.has(i.memoryId) ? 1 : 0) + shared(own, tokens(textOf(i)));
  return [...w.items.values()]
    .filter((i) => i.memoryId !== exclude && (i.kind === "project" ? w.live.has(i.memoryId) : i.kind === "plan" && !closed(i)))
    .map((item) => ({ item, score: near(item) }))
    .sort((a, b) => b.score - a.score || ms(b.item.touchedAt) - ms(a.item.touchedAt))
    .slice(0, 8)
    .map(({ item, score }) => ({ item, near: score > 0 }));
}
