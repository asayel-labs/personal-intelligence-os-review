// The short narrative of «تحوّلاتي»: composed by code from the summary, so it costs nothing and
// cannot state anything the record does not hold. Pure; the page and the evaluation use the same text.
import type { LifeDomain } from "../supabase/types.ts";
import type { Summary } from "./model.ts";

export type NarrativeStrings = {
  span: string; strongest: string; continued: string; corrections: string; unsettled: string; and: string; andLast: string;
  once: string; twice: string; times: string;
  /** "{subject}: from {a} to {b}" when both titles share the part before ": "; otherwise "from «{a}» to «{b}»". */
  fromTo: string; fromToWhole: string;
};
export type NarrativeFormat = { month: (iso: string) => string; number: (n: number) => string; title: (memoryId: string) => string; domain: (d: LifeDomain) => string };

const fill = (t: string, vars: Record<string, string>) => t.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

/**
 * What changed, named by the titles the memory had before and after the change (not its title today,
 * which may postdate the event): "scope: from chat assistant to semantic search". Same or missing
 * titles fall back to the one title there is.
 */
export function changeName(before: string | null | undefined, after: string | null | undefined, S: Pick<NarrativeStrings, "fromTo" | "fromToWhole">, fallback: string): string {
  const a = before?.trim();
  const b = after?.trim();
  if (!b) return a || fallback;
  if (!a || a === b) return b;
  const ia = a.indexOf(": ");
  const ib = b.indexOf(": ");
  if (ia > 0 && ib > 0 && a.slice(0, ia) === b.slice(0, ib)) return fill(S.fromTo, { subject: b.slice(0, ib), a: a.slice(ia + 2), b: b.slice(ib + 2) });
  return fill(S.fromToWhole, { a, b });
}

/** Sentences in order; empty parts are left out. */
export function composeNarrative(s: Summary, S: NarrativeStrings, f: NarrativeFormat): string[] {
  if (!s.start || s.count === 0) return [];
  const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(S.and)}${S.andLast}${xs[xs.length - 1]}`);
  const out = [fill(S.span, { start: f.month(s.start), n: f.number(s.count), domains: list(s.domains.map(f.domain)) })];
  const item = ({ event: e, times }: Summary["strongest"][number]) =>
    fill(times === 1 ? S.once : times === 2 ? S.twice : S.times, { title: changeName(e.before?.title, e.after?.title, S, f.title(e.memoryId)), date: f.month(e.at), n: f.number(times) });
  if (s.strongest.length) out.push(fill(S.strongest, { items: list(s.strongest.map(item)) }));
  if (s.steady.length) out.push(fill(S.continued, { items: list(s.steady.map(f.title)) }));
  if (s.corrections > 0) out.push(fill(S.corrections, { n: f.number(s.corrections) }));
  if (s.unsettled > 0) out.push(fill(S.unsettled, { n: f.number(s.unsettled) }));
  return out;
}
