// Presentation of checked claims as a readable answer (pure; no AI, nothing stored changes).
// The claims, their kinds and both verification layers stay exactly as checked: this only merges
// restatements of the same point, numbers each source once, and groups sentences into paragraphs.
import { searchNorm } from "../retrieval/glossary.ts";
import type { CheckedClaim, CitationCheck } from "./types.ts";

const tokens = (t: string) => new Set(searchNorm(t).split(" ").filter((w) => w.length > 1));

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / Math.min(a.size, b.size);
}

const citeKey = (c: Pick<CitationCheck, "type" | "id">) => `${c.type}:${c.id}`;

/**
 * Merge claims that restate the same point: same kind, same verdicts, and one sentence's words are
 * (almost) all contained in the other's. The longer sentence is kept; citations are united (a valid
 * check wins over a failed one for the same record). Different kinds or verdicts never merge, so a
 * downgraded claim cannot hide inside a fact.
 */
export function mergeRestatements(claims: CheckedClaim[], threshold = 0.8): CheckedClaim[] {
  const out: { claim: CheckedClaim; words: Set<string> }[] = [];
  for (const c of claims) {
    const words = tokens(c.text);
    const twin = out.find(
      (o) => o.claim.kind === c.kind && o.claim.downgraded === c.downgraded && o.claim.support === c.support && overlap(o.words, words) >= threshold,
    );
    if (!twin) {
      out.push({ claim: { ...c, citations: [...c.citations] }, words });
      continue;
    }
    const keep = c.text.length > twin.claim.text.length ? c.text : twin.claim.text;
    const cites = new Map(twin.claim.citations.map((x) => [citeKey(x), x]));
    for (const x of c.citations) {
      const prev = cites.get(citeKey(x));
      if (!prev || (!prev.ok && x.ok)) cites.set(citeKey(x), x);
    }
    twin.claim = { ...twin.claim, text: keep, citations: [...cites.values()] };
    twin.words = tokens(keep);
  }
  return out.map((o) => o.claim);
}

/** Each cited record gets one number, in order of first appearance. */
export function numberSources(claims: CheckedClaim[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const c of claims) for (const x of c.citations) if (!n.has(citeKey(x))) n.set(citeKey(x), n.size + 1);
  return n;
}

/** Sentences into short paragraphs: up to `size` claims each; abstentions and conflicts stand alone. */
export function paragraphs(claims: CheckedClaim[], size = 3): CheckedClaim[][] {
  const out: CheckedClaim[][] = [];
  let cur: CheckedClaim[] = [];
  for (const c of claims) {
    const alone = c.kind === "missing" || c.kind === "conflict";
    if (alone || cur.length >= size) {
      if (cur.length) out.push(cur);
      cur = [];
    }
    if (alone) out.push([c]);
    else cur.push(c);
  }
  if (cur.length) out.push(cur);
  return out;
}

export { citeKey };

export type AnswerLayout = {
  /** The direct answer: the first claim that is not an abstention or a conflict (null when none). */
  lead: number | null;
  /** Supporting points, in the model's order. */
  points: number[];
  conflicts: number[];
  /** What is missing, always last. */
  missing: number[];
  /** Claims whose kind label is shown: a label appears only where the kind changes, never repeated. */
  marked: Set<number>;
};

/**
 * Direct answer first, then short points, then conflicts, then what is missing. The lead's
 * kind is shown once as the answer's type; points are grouped by kind so each kind is named once,
 * and a plain fact needs no name. Presentation only: the checked claims are unchanged.
 */
export function answerLayout(claims: Pick<CheckedClaim, "kind">[]): AnswerLayout {
  const idx = claims.map((_, i) => i);
  const lead = idx.find((i) => claims[i].kind !== "missing" && claims[i].kind !== "conflict") ?? null;
  // Points of one kind stay together (the lead's kind first, then in order of first appearance), so
  // each kind is named once; within a kind the model's order (most important first) is kept.
  const raw = idx.filter((i) => i !== lead && claims[i].kind !== "missing" && claims[i].kind !== "conflict");
  const order = [...new Set([...(lead === null ? [] : [claims[lead].kind]), ...raw.map((i) => claims[i].kind)])];
  const points = [...raw].sort((x, y) => order.indexOf(claims[x].kind) - order.indexOf(claims[y].kind) || x - y);
  const conflicts = idx.filter((i) => claims[i].kind === "conflict");
  const missing = idx.filter((i) => claims[i].kind === "missing");
  const marked = new Set<number>();
  let prev = lead === null ? null : claims[lead].kind;
  for (const i of points) {
    if (claims[i].kind !== prev && claims[i].kind !== "fact") marked.add(i);
    prev = claims[i].kind;
  }
  if (conflicts.length) marked.add(conflicts[0]);
  if (missing.length && lead !== null) marked.add(missing[0]);
  return { lead, points, conflicts, missing, marked };
}

/**
 * A claim's assumptions as one short line: "I assume that…" openers and trailing marks are
 * dropped, because the interface already prefixes the line with "assuming". Shown for any reasoned
 * claim that states them, including one the checks demoted, so the grounds stay visible.
 */
export function assumptionLine(list: readonly string[] | null | undefined): string | null {
  const parts = (list ?? [])
    .map((a) => a.trim()
      // The label already says "assuming": drop a repeated lead-in verb, keep the clause ("أن …") whole.
      .replace(/^(?:أفترض|افترض|نفترض|بافتراض|على افتراض)\s+/u, "")
      .replace(/^(?:i assume|assuming|we assume)(?:\s+that)?\s+/iu, "")
      .replace(/[.،؛;:]+$/u, "")
      .trim())
    .filter(Boolean);
  if (!parts.length) return null;
  return `${parts.join(/\p{Script=Arabic}/u.test(parts.join("")) ? "؛ " : "; ")}.`;
}
