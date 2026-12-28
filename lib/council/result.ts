// Council result, organised for reading (pure, no AI). The stored synthesis and disagreement map
// are shown most-important-first: a short headline, at most two lines of explanation, at most three
// reasons, the key agreement and disagreement, and what is missing or assumed without repeats.
// Nothing is dropped: everything not in the summary is returned in `rest` for the folded details.
import type { CheckedClaim } from "../evidence/types.ts";
import type { DisagreementMap } from "./protocol.ts";
import { searchNorm } from "../retrieval/glossary.ts";

/**
 * Model text is plain prose in this UI: Markdown markers the model sometimes adds ("**bold**",
 * "## heading", "`code`", "[text](url)", "- " bullets) are removed for display. Words are never changed.
 */
export function plainText(s: string): string {
  return s
    .replace(/\[([^\]\n]+)\]\((?:[^)\s]+)\)/g, "$1")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*•][ \t]+/gm, "")
    .replace(/\*\*|__/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// A dot after a title ("د. حصة"، "م. سعد"، "Dr. Lee") does not end a sentence.
const SENTENCE_END = /(?<!(?:^|\s)(?:د|م|Dr|Mr|Ms))\.(?=\s|$)|[!?؟。](?=\s|$)|\n+/gu;

/** Sentences of a text, end marks kept. */
export function sentences(s: string): string[] {
  const out: string[] = [];
  let last = 0;
  for (const m of s.matchAll(SENTENCE_END)) {
    const end = (m.index ?? 0) + m[0].length;
    const part = s.slice(last, end).trim();
    if (part) out.push(part);
    last = end;
  }
  const tail = s.slice(last).trim();
  if (tail) out.push(tail);
  return out;
}

/** At most `n` sentences and `max` characters, cut at a word boundary; `clipped` when anything was left out. */
export function clip(s: string, n: number, max: number): { text: string; clipped: boolean } {
  const all = sentences(s);
  let text = all.slice(0, n).join(" ");
  let clipped = all.length > n;
  if (text.length > max) {
    const cut = text.slice(0, max);
    const space = cut.lastIndexOf(" ");
    text = `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s،,;؛:]+$/u, "")}…`;
    clipped = true;
  }
  return { text, clipped };
}

/**
 * Splits a long sentence for a headline: the part up to the last clause break (؛ ; : — then ، ,) that
 * fits `max`, and the remainder, so nothing is cut mid-word or dropped. Falls back to `clip` when the
 * sentence has no usable break.
 */
export function lead(s: string, max: number): { head: string; tail: string; clipped: boolean } {
  if (s.length <= max) return { head: s, tail: "", clipped: false };
  const window = s.slice(0, max + 1);
  for (const marks of [/[؛;:—–]/gu, /[،,]/gu]) {
    let at = -1;
    for (const m of window.matchAll(marks)) at = m.index ?? at;
    if (at >= max * 0.35) return { head: s.slice(0, at).trim(), tail: s.slice(at + 1).trim(), clipped: false };
  }
  const c = clip(s, 1, max);
  return { head: c.text, tail: "", clipped: true };
}

const tokens = (s: string) => new Set(searchNorm(s).split(" ").filter((w) => w.length >= 3));

/** Two short texts say the same thing: at least two words and most of the smaller one's words are shared. */
export function similar(a: string, b: string): boolean {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return searchNorm(a) === searchNorm(b);
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common >= Math.min(2, x.size, y.size) && common / Math.min(x.size, y.size) >= 0.6;
}

/** Keeps the first of each group of texts that say the same thing (order preserved). */
export function dedupe(xs: string[]): string[] {
  const out: string[] = [];
  for (const x of xs) if (x.trim() && !out.some((o) => similar(o, x))) out.push(x);
  return out;
}

const firm = (c: CheckedClaim) => (c.kind === "fact" || c.kind === "inference") && !c.downgraded;
const cited = (c: CheckedClaim) => c.citations.some((x) => x.ok);

export type ResultInput = {
  recommendation: string;
  /** The decision record's title (pending proposal or synthesis), when there is one. */
  decisionTitle?: string | null;
  claims: CheckedClaim[];
  whatWouldChange: string[];
  map: DisagreementMap | null;
};

export type ResultView = {
  headline: string;
  /** At most two sentences; `explanationClipped` when the full recommendation says more. */
  explanation: string;
  explanationClipped: boolean;
  /** At most three firm claims: cited ones first, facts before inferences, stored order otherwise. */
  reasons: CheckedClaim[];
  agree: string | null;
  differ: { point: string; positions: string } | null;
  missing: string[];
  assumptions: string[];
  rest: {
    /** The full recommendation, Markdown removed. */
    recommendation: string;
    reasons: CheckedClaim[];
    /** Every non-firm claim (missing, assumption, conflict, uncertain, outdated, downgraded), with its citations. */
    open: CheckedClaim[];
    missing: string[];
    assumptions: string[];
    whatWouldChange: string[];
  };
};

export const SUMMARY_LIMITS = { headline: 90, explanation: 220, reasons: 3, gaps: 3 } as const;

export function organizeResult(r: ResultInput): ResultView {
  const recommendation = plainText(r.recommendation);
  const claims = r.claims.map((c) => ({ ...c, text: plainText(c.text) }));
  const title = r.decisionTitle ? plainText(r.decisionTitle) : "";

  let headline: string;
  let body: string;
  let headClipped: boolean;
  if (title) {
    const l = lead(title, SUMMARY_LIMITS.headline);
    headline = l.head;
    headClipped = l.clipped || Boolean(l.tail);
    body = recommendation;
  } else {
    const [first = recommendation, ...others] = sentences(recommendation);
    const l = lead(first, SUMMARY_LIMITS.headline);
    headline = l.head;
    headClipped = l.clipped;
    body = [l.tail, ...others].filter(Boolean).join(" ");
  }
  const exp = clip(body, 2, SUMMARY_LIMITS.explanation);

  const strong = claims.filter(firm);
  const ranked = [...strong].sort((a, b) => Number(cited(b)) - Number(cited(a)) || Number(b.kind === "fact") - Number(a.kind === "fact"));
  // Three facts would hide what they mean together: the last place goes to the first cited inference.
  const top = ranked.slice(0, SUMMARY_LIMITS.reasons);
  const meaning = ranked.find((c) => c.kind === "inference" && cited(c));
  const reasons = meaning && !top.includes(meaning) ? [...top.slice(0, -1), meaning] : top;
  const open = claims.filter((c) => !firm(c));

  const map = r.map;
  const agree = map?.agreements[0] ? plainText(map.agreements[0]) : null;
  const d = map?.disagreements[0];
  const differ = d ? { point: plainText(d.point), positions: plainText(d.positions) } : null;

  const shown = [headline, exp.text, ...reasons.map((c) => c.text)];
  const fresh = (xs: string[]) => dedupe(xs.map(plainText)).filter((x) => !shown.some((s) => similar(s, x)));
  const missing = fresh([...open.filter((c) => c.kind === "missing").map((c) => c.text), ...(map?.missing_information ?? [])]);
  const assumptions = fresh([...open.filter((c) => c.kind === "assumption").map((c) => c.text), ...(map?.unresolved_assumptions ?? [])]).filter(
    (x) => !missing.some((m) => similar(m, x)),
  );

  // A missing piece or assumption already listed in the summary is not repeated under the details;
  // claims that carry citations stay (their sources are the point of the details).
  const listed = [...missing.slice(0, SUMMARY_LIMITS.gaps), ...assumptions.slice(0, SUMMARY_LIMITS.gaps)];
  const openRest = open.filter(
    (c) => !((c.kind === "missing" || c.kind === "assumption") && !c.citations.length && listed.some((x) => similar(x, c.text))),
  );

  return {
    headline,
    explanation: exp.text,
    explanationClipped: exp.clipped || headClipped,
    reasons,
    agree,
    differ,
    missing: missing.slice(0, SUMMARY_LIMITS.gaps),
    assumptions: assumptions.slice(0, SUMMARY_LIMITS.gaps),
    rest: {
      recommendation,
      reasons: ranked.filter((c) => !reasons.includes(c)),
      open: openRest,
      missing: missing.slice(SUMMARY_LIMITS.gaps),
      assumptions: assumptions.slice(SUMMARY_LIMITS.gaps),
      whatWouldChange: dedupe(r.whatWouldChange.map(plainText)),
    },
  };
}
