/**
 * Pure chunker (ARCHITECTURE §9): ~800-token-equivalent chunks approximated by characters, with
 * overlap, preferring paragraph → line → sentence → clause → word boundaries. Works for Arabic
 * (؟ ، ؛ are boundaries) and never splits a surrogate pair or detaches a combining mark.
 *
 * Invariant: chunk.content === text.slice(chunk.charStart, chunk.charEnd) — offsets are exact
 * positions in the normalised source text, so quotes can be traced back to the original.
 * Chunks never start or end with whitespace; whitespace-only text yields no chunks.
 */

export type TextChunk = { idx: number; content: string; charStart: number; charEnd: number };
export type ChunkOptions = { target?: number; overlap?: number; min?: number };

export const CHUNK_DEFAULTS = { target: 3000, overlap: 300 } as const;

const BREAKS: { re: RegExp; at: "start" | "end" }[] = [
  { re: /\n[ \t]*\n/g, at: "start" }, // paragraph
  { re: /\n/g, at: "start" }, // line
  { re: /[.!?؟…]+["'”’»)\]]*(?=\s)/g, at: "end" }, // sentence
  { re: /[،؛;:,](?=\s)/g, at: "end" }, // clause
  { re: /\s/g, at: "start" }, // word
];

const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);

function isUnsafeCut(text: string, i: number): boolean {
  if (i <= 0 || i >= text.length) return false;
  const prev = text.charCodeAt(i - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) return true; // inside a surrogate pair
  return /\p{M}/u.test(text[i]); // next char is a combining mark (e.g. Arabic harakat)
}

function safeCut(text: string, i: number, lo: number): number {
  let j = i;
  while (j > lo && isUnsafeCut(text, j)) j--;
  return j > lo ? j : i;
}

/** Best end position in (lo, hi]: the last boundary of the highest-priority kind found. */
function findBreak(text: string, lo: number, hi: number): number {
  const region = text.slice(lo, Math.min(text.length, hi + 1));
  for (const { re, at } of BREAKS) {
    let best = -1;
    for (const m of region.matchAll(re)) {
      const pos = lo + (m.index ?? 0) + (at === "end" ? m[0].length : 0);
      if (pos > lo && pos <= hi) best = pos;
    }
    if (best > 0) return best;
  }
  return safeCut(text, hi, lo);
}

/** Where the next chunk starts: inside the last `overlap` characters, at a sentence or word start. */
function overlapStart(text: string, end: number, overlap: number, prevStart: number): number {
  const from = Math.max(prevStart + 1, end - overlap);
  const region = text.slice(from, end);
  const sentence = /[.!?؟…]+["'”’»)\]]*\s+/.exec(region);
  if (sentence && from + sentence.index + sentence[0].length < end) return from + sentence.index + sentence[0].length;
  const word = /\s+/.exec(region);
  if (word && from + word.index + word[0].length < end) return from + word.index + word[0].length;
  return safeCut(text, from, prevStart);
}

function skipSpace(text: string, i: number): number {
  while (i < text.length && isSpace(text[i])) i++;
  return i;
}

function trimEnd(text: string, start: number, end: number): number {
  while (end > start && isSpace(text[end - 1])) end--;
  return end;
}

export function chunkText(text: string, opts: ChunkOptions = {}): TextChunk[] {
  const target = Math.max(50, Math.floor(opts.target ?? CHUNK_DEFAULTS.target));
  const overlap = Math.min(Math.max(0, Math.floor(opts.overlap ?? CHUNK_DEFAULTS.overlap)), Math.floor(target / 3));
  // min > overlap guarantees every chunk ends after the previous one (no chunk nested in another).
  const min = Math.min(target - 1, Math.max(overlap + 1, Math.floor(opts.min ?? target * 0.5)));
  const n = text.length;
  const out: TextChunk[] = [];
  let start = skipSpace(text, 0);

  while (start < n) {
    let end = n - start <= target ? n : findBreak(text, start + min, start + target);
    end = trimEnd(text, start, end);
    if (end <= start) end = safeCut(text, Math.min(n, start + target), start); // defensive: always progress
    out.push({ idx: out.length, content: text.slice(start, end), charStart: start, charEnd: end });
    if (skipSpace(text, end) >= n) break;
    let next = overlap > 0 ? skipSpace(text, overlapStart(text, end, overlap, start)) : skipSpace(text, end);
    if (next <= start || next >= end + 1 + overlap) next = skipSpace(text, end);
    start = next;
  }
  return out;
}
