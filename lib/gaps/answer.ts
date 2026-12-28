// From an answer to knowledge proposals. Pure: code writes the proposal, no model needed.
// Nothing here changes knowledge: every draft goes to the review batch the owner approves.
import { normalizeText } from "../ingest/file.ts";
import type { Gap, GapType, Item } from "./types.ts";

export const CHOICES = ["still", "done", "postponed", "paused", "dropped", "confirmed", "linked"] as const;
export type Choice = (typeof CHOICES)[number];

/** The ready answers each question offers; every question also takes free text. */
export function choicesFor(gap: Pick<Gap, "type" | "item">): Choice[] {
  const works = gap.item && ["project", "goal", "plan"].includes(gap.item.kind);
  const byType: Record<GapType, Choice[]> = {
    deadline_passed: ["done", "postponed", "dropped"],
    ended: ["done", "still"],
    open_decision: [],
    asked: [],
    upstream_changed: ["still", "dropped"],
    uncertain: ["confirmed", "dropped"],
    no_basis: ["confirmed"],
    stale: works ? ["still", "done", "paused", "dropped"] : ["still"],
    missing_link: ["linked"],
    unserved_goal: [],
    no_goal: [],
  };
  return byType[gap.type];
}
export const needsDate = (c: Choice) => c === "done" || c === "postponed";

export type Answer =
  | { mode: "choice"; choice: Choice; date?: string }
  | { mode: "target"; target: string }
  | { mode: "text"; text: string }
  /** "The information itself is wrong": the right text, or nothing to withdraw it. */
  | { mode: "premise"; text?: string };

/** Sentences written into the knowledge itself, in the owner's language. `{date}` is filled here. */
export type Words = {
  reason: string; answerTitle: string; linkReason: string; planTitle: string; goalTitle: string;
  state: { done: string; postponed: string; paused: string; dropped: string; still: string };
  day: (iso: string) => string;
};

export type Draft = {
  type: "version" | "retraction" | "memory" | "link";
  payload: Record<string, unknown>;
  /** This link starts at the memory drafted before it (its id is known only once stored). */
  fromPrevious?: true;
};
export type AnswerError = "empty" | "date_missing" | "date_ahead" | "date_past" | "not_offered";
export type Built = { ok: true; drafts: Draft[] } | { ok: false; error: AnswerError };

export const TEXT_MAX = 2000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const instant = (day: string) => `${day}T00:00:00.000Z`;
const validDay = (d: string | undefined): d is string => Boolean(d && DAY_RE.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d);
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** `isPrivate`: the item never reaches the AI, so the answer stays on it instead of a new, open item. */
export function buildAnswer(gap: Gap, a: Answer, w: Words, now: string, opts: { isPrivate?: boolean } = {}): Built {
  const today = now.slice(0, 10);
  const item = gap.item;
  const version = (i: Item, p: { content: string; from?: string; epistemic?: string; change?: "update" | "correct"; to?: string | null }): Draft => ({
    type: "version",
    payload: {
      memory_id: i.memoryId, change_type: p.change ?? "update", title: i.title, content: p.content, valid_from: p.from ?? startFor(i, today),
      ...(p.to ? { valid_to: p.to } : {}), ...(p.epistemic ? { epistemic_status: p.epistemic } : {}), reason: w.reason, expected_version: i.versionNo,
    },
  });
  const append = (i: Item, line: string, more: Omit<Parameters<typeof version>[1], "content"> = {}) => version(i, { content: `${i.content}\n${line}`.trim(), ...more });
  const ok = (...drafts: Draft[]): Built => ({ ok: true, drafts });
  const no = (error: AnswerError): Built => ({ ok: false, error });
  const link = (from: string | null, to: string, relation: string): Draft => ({
    type: "link", payload: { ...(from ? { from_memory_id: from } : {}), to_memory_id: to, relation_type: relation, reason: w.linkReason, classification: "user" },
    ...(from ? {} : { fromPrevious: true as const }),
  });

  if (a.mode === "premise") {
    if (!item) return no("not_offered");
    const text = normalizeText(a.text ?? "").slice(0, TEXT_MAX);
    if (text) return ok(version(item, { content: text, from: item.validFrom, to: item.validTo, change: "correct" }));
    return ok({ type: "retraction", payload: { memory_id: item.memoryId, valid_from: item.validFrom, ...(item.validTo ? { valid_to: item.validTo } : {}), reason: w.reason, expected_version: item.versionNo } });
  }

  if (a.mode === "target") {
    return gap.type === "unserved_goal" && item ? ok(link(a.target, item.memoryId, "advances_goal")) : no("not_offered");
  }

  if (a.mode === "choice") {
    if (!item || !choicesFor(gap).includes(a.choice)) return no("not_offered");
    if (needsDate(a.choice) && !validDay(a.date)) return no("date_missing");
    // After an end date, the next period starts where the last one stopped.
    const from = gap.type === "ended" ? item.validTo! : undefined;
    switch (a.choice) {
      case "done":
        if (a.date! > today) return no("date_ahead");
        return ok(append(item, fill(w.state.done, w.day(a.date!)), { from: from ?? startFor(item, a.date!, today) }));
      case "postponed":
        if (a.date! <= today) return no("date_past");
        return ok(append(item, fill(w.state.postponed, w.day(a.date!))));
      case "paused": return ok(append(item, w.state.paused));
      case "dropped": return ok(append(item, fill(w.state.dropped, w.day(today))));
      case "still": return ok(from ? append(item, w.state.still, { from }) : version(item, { content: item.content }));
      case "confirmed": return ok(version(item, { content: item.content, epistemic: "fact" }));
      case "linked": {
        const [p, x] = gap.other!.kind === "person" ? [gap.other!, item] : item.kind === "person" ? [item, gap.other!] : [null, null];
        return ok(p && x ? link(x.memoryId, p.memoryId, "involves") : link(item.memoryId, gap.other!.memoryId, "relates_to"));
      }
    }
  }

  const text = normalizeText(a.text).slice(0, TEXT_MAX);
  if (text.length < 2) return no("empty");
  const fresh = (kind: string, title: string, epistemic: string): Draft => ({
    type: "memory", payload: { kind, title: clip(title, 200), content: text, epistemic_status: epistemic, valid_from: instant(today), valid_to: null, reason: w.reason },
  });
  switch (gap.type) {
    case "no_goal": return ok(fresh("goal", w.goalTitle, "fact"));
    case "asked":
      return opts.isPrivate ? ok(append(item!, text)) : ok(fresh("fact", w.answerTitle.replace("{question}", gap.demand!.text.replace(/[؟?]\s*$/u, "")), "fact"), link(null, item!.memoryId, "relates_to"));
    case "unserved_goal":
      return opts.isPrivate ? ok(append(item!, text)) : ok(fresh("plan", w.planTitle.replace("{title}", item!.title), "plan"), link(null, item!.memoryId, "advances_goal"));
    case "open_decision": return ok(version(item!, { content: text, epistemic: "decision" }));
    case "stale":
    case "no_basis": return ok(version(item!, { content: text }));
    default: return ok(append(item!, text, gap.type === "ended" ? { from: item!.validTo! } : {}));
  }
}

const fill = (s: string, date: string) => s.replace("{date}", date);

/** A change starts on its own day, but never before (or at) the version it follows: that would rewrite the past. */
function startFor(i: Item, day: string, today = day): string {
  const at = instant(day);
  if (Date.parse(at) > Date.parse(i.validFrom)) return at;
  const t = instant(today);
  return Date.parse(t) > Date.parse(i.validFrom) ? t : i.validFrom;
}
