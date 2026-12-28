// What the story shows first: the few shifts that matter in each stage, said briefly. Pure display
// logic over the events of model.ts. Nothing is dropped: every event stays in the stage's full list.
import type { LifeDomain, MemoryKind } from "../supabase/types.ts";
import { brief, cleanTitle, type Lang } from "../text/brief.ts";
import type { Chapter, EvoEvent, Phase } from "./model.ts";
import { coverage, tokens } from "./text.ts";

const DAY = 86_400_000;
const SHIFTS = 3;
/** Kinds with no moment of their own: first writing one down says when it was recorded, not that life changed. */
const TIMELESS: ReadonlySet<MemoryKind> = new Set(["belief", "preference", "fact", "idea", "skill", "interest", "lesson", "memory"] as MemoryKind[]);
const PATH: ReadonlySet<LifeDomain> = new Set(["career", "education", "projects", "goals"] as LifeDomain[]);
const BULK = 5;

export type Shift = {
  key: string; lead: EvoEvent; events: EvoEvent[]; phases: Phase[]; title: string; at: string; domain: LifeDomain;
  /** A real change: what it was and what it became. */
  change: { before: string; after: string } | null;
  /** Otherwise one or two sentences; empty when the record says no more than the title. */
  text: string;
};
/** A stage's heading says what moved in it; the shifts under it carry their own titles, so none is repeated. */
export type Heading = { type: "move"; from: string; to: string } | { type: "changed" | "began" | "ended"; domains: LifeDomain[] } | { type: "quiet" };
export type Stage = { chapter: Chapter; heading: Heading; shifts: Shift[] };

const sentences = (s: string) => (s.match(/[^.!؟?؛\n]+[.!؟?؛]*/gu) ?? []).map((x) => x.trim()).filter(Boolean);
/** Only what differs between the two states; the titles when their texts say nothing more. */
function contrast(e: EvoEvent, lang: Lang): { before: string; after: string } | null {
  if (!e.before || !e.after) return null;
  const read = (s: NonNullable<EvoEvent["before"]>, max: number) => brief(s.content, { lang, max }).text;
  const [a, b] = [sentences(read(e.before, 2000)), sentences(read(e.after, 2000))];
  const only = (xs: string[], ys: string[]) => brief(xs.filter((x) => !ys.includes(x)).join(" "), { lang, max: 130 }).text;
  const [ta, tb] = [cleanTitle(e.before.title, lang), cleanTitle(e.after.title, lang)];
  const before = only(a, b) || (ta !== tb ? ta : read(e.before, 130));
  const after = only(b, a) || (ta !== tb ? tb : read(e.after, 130));
  return before && after && before !== after ? { before, after } : null;
}

const real = (e: EvoEvent) => e.phase === "changed" && !e.ambiguous && !e.conflicted && (e.label === "world_change" || e.label === "status_change");

/** Days on which many items were first recorded at once: an import, not a day of many beginnings. */
export function importDays(events: EvoEvent[]): Set<string> {
  const first = new Map<string, string>();
  for (const e of events) first.set(e.memoryId, e.knownSince.slice(0, 10));
  const n = new Map<string, number>();
  for (const d of first.values()) n.set(d, (n.get(d) ?? 0) + 1);
  return new Set([...n].filter(([, k]) => k >= BULK).map(([d]) => d));
}

/** Something known, not something that happened then: its start is only the day it was written down. */
function isBaseline(e: EvoEvent, imports: Set<string>): boolean {
  if (e.phase !== "began") return false;
  const dated = Math.abs(Date.parse(e.knownSince) - Date.parse(e.at)) > 2 * DAY;
  const imported = imports.has(e.knownSince.slice(0, 10));
  if (TIMELESS.has(e.kind) && !PATH.has(e.domain)) return !dated || imported;
  return !dated && (imported || TIMELESS.has(e.kind));
}

const titleOf = (e: EvoEvent) => (e.phase === "ended" ? e.before : e.after)?.title ?? "";
const head = (t: string) => (/^(.{2,}?)\s+[—–]\s+/u.exec(t)?.[1] ?? t).trim();
/** One matter told by several items: the same words, or two notes of one project ("منبر — …"). */
function sameMatter(a: EvoEvent, b: EvoEvent): boolean {
  if (a.memoryId === b.memoryId) return true;
  if (a.domain !== b.domain) return false;
  const [x, y] = [tokens(titleOf(a)), tokens(titleOf(b))];
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  if (s.length >= 2 && coverage(s, l) >= 0.8) return true;
  return a.kind === "project" && b.kind === "project" && head(titleOf(a)) === head(titleOf(b));
}

function toShift(events: EvoEvent[], lang: Lang): Shift {
  const inTime = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // What the group is called: its latest real change, else its most telling event; a title in the reader's language first.
  const lead = [...inTime].reverse().find(real)
    ?? [...inTime].sort((a, b) => Number(cleanTitle(titleOf(b), lang) !== titleOf(b)) - Number(cleanTitle(titleOf(a), lang) !== titleOf(a)) || b.significance - a.significance)[0];
  const said = lead.phase === "ended" ? lead.before : lead.after;
  return {
    key: lead.id, lead, events: inTime, phases: [...new Set(inTime.map((e) => e.phase))], title: cleanTitle(titleOf(lead), lang), at: lead.at, domain: lead.domain,
    change: real(lead) ? contrast(lead, lang) : null,
    text: brief(said?.content, { lang, title: said?.title, max: 160 }).text,
  };
}

function headingOf(shifts: Shift[]): Heading {
  const domains = (xs: Shift[]) => [...new Set([...xs].sort((a, b) => b.lead.significance - a.lead.significance).map((s) => s.domain))].slice(0, 2);
  const changed = shifts.filter((s) => real(s.lead));
  if (changed.length) return { type: "changed", domains: domains(changed) };
  // One role ends and another starts: that is the shift, not either half of it.
  const role = (p: Phase) => shifts.find((s) => s.domain === "career" && s.lead.phase === p && s.phases.length === 1);
  const [end, start] = [role("ended"), role("began")];
  if (end && start && Date.parse(start.at) >= Date.parse(end.at) - 62 * DAY) return { type: "move", from: end.title, to: start.title };
  const began = shifts.filter((s) => s.phases.at(-1) === "began");
  if (began.length) return { type: "began", domains: domains(began) };
  return shifts.length ? { type: "ended", domains: domains(shifts) } : { type: "quiet" };
}

/** Stages in order, each with its heading and at most three shifts. */
export function digest(chapters: Chapter[], events: EvoEvent[], lang: Lang): Stage[] {
  const imports = importDays(events);
  return chapters.map((chapter) => {
    const groups: EvoEvent[][] = [];
    for (const e of chapter.events) {
      if (e.conflicted || (e.phase === "changed" && !real(e)) || isBaseline(e, imports)) continue;
      const g = groups.find((x) => x.some((y) => sameMatter(y, e)));
      if (g) g.push(e);
      else groups.push([e]);
    }
    const weight = (s: Shift) => (real(s.lead) ? 10 : PATH.has(s.domain) ? 5 : 0) + s.lead.significance;
    const shifts = groups.map((g) => toShift(g, lang)).sort((a, b) => weight(b) - weight(a)).slice(0, SHIFTS);
    return { chapter, heading: headingOf(shifts), shifts: shifts.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) };
  });
}

/** The one shift worth a sentence at the top: a real change if there is one, the most consequential. */
export function strongest(stages: Stage[]): Shift | null {
  const all = stages.flatMap((s) => s.shifts);
  const pool = all.some((s) => s.change) ? all.filter((s) => s.change) : all;
  return pool.sort((a, b) => b.lead.significance - a.lead.significance || Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
}
