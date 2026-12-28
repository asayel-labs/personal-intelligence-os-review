import type { EvidenceRef } from "./protocol.ts";
import { searchNorm } from "../retrieval/glossary.ts";
import { meaningfulWords } from "../retrieval/query.ts";

/**
 * What the question itself names: the owner's own records that share its distinctive words,
 * above all an earlier decision on the same matter. Ranked search alone can leave them below the cut
 * of a small pack. Deterministic, no model; reads the as-of knowledge the session already loaded.
 *
 * Each question word weighs by its rarity in the owner's knowledge. A record qualifies with at least
 * two of them and a third of the best score, so one common word ("new", "December") pulls in nothing.
 */
export const DIRECT_MAX = 4;
const MIN_WORDS = 2;
const MIN_SHARE = 1 / 3;

export type DirectCandidate = { version_id: string; kind: string; title: string; content: string };

const wordsOf = (text: string) => new Set(meaningfulWords(text).map(searchNorm).filter((w) => w.length >= 2));

/**
 * True when a source excerpt says nothing a record in the pack does not: most of its words, and every
 * number, are already there. An excerpt that corrects a date ("8 December, not 15") is never dropped.
 */
export function addsNothing(excerpt: string, record: string): boolean {
  const mine = [...wordsOf(excerpt)];
  const there = wordsOf(record);
  const digits = (s: string): string[] => s.normalize("NFKC").match(/\p{Nd}+/gu) ?? [];
  const known = new Set(digits(record));
  if (!mine.length || digits(excerpt).some((n) => !known.has(n))) return false;
  return mine.filter((w) => there.has(w)).length / mine.length >= 0.6;
}

/**
 * Sources that only back an earlier, replaced version of a record in the pack (a calendar copy that
 * says 15 December when the record was corrected to 8). Beside the corrected record, their excerpt
 * reads as a live conflict that the owner already settled. A source that also backs a current version stays.
 */
export function replacedSources(versions: { id: string; source_id: string | null }[], current: ReadonlySet<string>): Set<string> {
  const live = new Set(versions.filter((v) => current.has(v.id)).map((v) => v.source_id));
  return new Set(versions.flatMap((v) => (v.source_id && !live.has(v.source_id) ? [v.source_id] : [])));
}

export function pickDirect(known: DirectCandidate[], question: string, max = DIRECT_MAX): EvidenceRef[] {
  const asked = [...wordsOf(question)];
  const docs = known.map((k) => ({ k, words: wordsOf(`${k.title} ${k.content}`) }));
  const weight = new Map(asked.map((w) => {
    const n = docs.filter((d) => d.words.has(w)).length;
    return [w, n ? Math.log(1 + docs.length / n) : 0];
  }));
  const scored = docs
    .map((d) => {
      const hit = asked.filter((w) => d.words.has(w));
      return { k: d.k, n: hit.length, score: hit.reduce((s, w) => s + weight.get(w)!, 0) };
    })
    .filter((x) => x.n >= MIN_WORDS)
    .sort((a, b) => b.score - a.score || Number(b.k.kind === "decision") - Number(a.k.kind === "decision") || a.k.version_id.localeCompare(b.k.version_id));
  const best = scored[0]?.score ?? 0;
  return scored
    .filter((x) => x.score >= best * MIN_SHARE)
    .slice(0, max)
    .map((x) => ({ type: "version" as const, id: x.k.version_id }));
}
