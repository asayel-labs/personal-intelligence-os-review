// Pure text matching for the AI privacy fence. No I/O, so it is unit-tested directly.
//
// A private text is cut into overlapping windows of WINDOW characters (step STEP) after
// normalisation. Any verbatim passage of at least WINDOW + STEP characters copied from a private
// text contains at least one whole window, so excerpts, quotes and truncations are caught.
// Short texts (titles) are kept whole from MIN_WHOLE characters. Paraphrases are not detected:
// that is what layer 1 (dropping private items by id) is for.

export const WINDOW = 32;
export const STEP = 16;
export const MIN_WHOLE = 12;

const TATWEEL = /ـ/g;
const MARKS = /[ً-ٰٟ]/g; // Arabic diacritics: text may be sent with or without them

export function normalizeForMatch(s: string): string {
  return s.normalize("NFC").replace(TATWEEL, "").replace(MARKS, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function windows(text: string): string[] {
  const t = normalizeForMatch(text);
  if (t.length < MIN_WHOLE) return [];
  if (t.length <= WINDOW) return [t];
  const out: string[] = [];
  for (let i = 0; i + WINDOW <= t.length; i += STEP) out.push(t.slice(i, i + WINDOW));
  if ((t.length - WINDOW) % STEP !== 0) out.push(t.slice(t.length - WINDOW)); // the tail
  return out;
}

/**
 * Fragments of the private texts, minus any fragment that also occurs in an allowed text (the
 * owner allowed that wording elsewhere, so it cannot identify the private item).
 */
export function privateFragments(privateTexts: string[], allowedTexts: string[]): string[] {
  const set = new Set(privateTexts.flatMap(windows));
  if (set.size === 0) return [];
  const allowed = allowedTexts.map(normalizeForMatch).join("\n");
  return [...set].filter((f) => !allowed.includes(f));
}

export function containsFragment(parts: string[], fragments: string[]): boolean {
  if (!fragments.length) return false;
  const hay = normalizeForMatch(parts.join("\n"));
  return fragments.some((f) => hay.includes(f));
}
