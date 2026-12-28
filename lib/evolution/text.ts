// Text comparison helpers for change classification (pure; shared with tests).
// Arabic is normalised the same way as the database search normaliser: no tashkeel/tatweel,
// unified alef forms, ى→ي, ة→ه, Arabic-Indic digits → ASCII. Stored text is never changed.

const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const AR_DIGITS: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

export function normalize(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFKC")
    .replace(TASHKEEL, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩۰-۹]/g, (d) => AR_DIGITS[d] ?? d)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%.\s-]/gu, " ")
    .replace(/(?<!\d)[.-]|[.-](?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Function words that carry no claim (Arabic + English); kept short on purpose.
const STOP = new Set([
  "في", "من", "الي", "علي", "عن", "مع", "ثم", "او", "ان", "هذا", "هذه", "ذلك", "التي", "الذي", "كان", "كانت", "قد", "لقد", "ما", "لا",
  "و", "ب", "ل", "هو", "هي", "انا", "عند", "بعد", "قبل", "كل", "بين", "حتي", "منذ", "ايضا", "فقط", "جدا",
  "the", "a", "an", "of", "to", "in", "on", "at", "for", "and", "or", "is", "are", "was", "were", "be", "with", "by", "as", "it", "this", "that",
  "i", "my", "me", "now", "also", "very", "just",
]);

/** Leading Arabic article/prefixes dropped from words of ≥ 2 more letters. */
function stem(w: string): string {
  const m = /^(وال|بال|كال|فال|لل|ال)(.{2,})$/.exec(w);
  return m ? m[2] : w;
}

export function tokens(s: string | null | undefined): string[] {
  return normalize(s)
    .split(" ")
    .map(stem)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** Numbers and years in a text ("2026", "15", "3.5", "40%") — a change in these is a change in substance. */
export function numbers(s: string | null | undefined): Set<string> {
  return new Set(normalize(s).match(/\d+(?:\.\d+)?%?/g) ?? []);
}

export function jaccard(a: readonly string[], b: readonly string[]): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 && B.size === 0) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Share of `a`'s distinct tokens that also appear in `b`. */
export function coverage(a: readonly string[], b: readonly string[]): number {
  const A = new Set(a);
  if (A.size === 0) return 1;
  const B = new Set(b);
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / A.size;
}

export function sameSet<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** True when any stem from `list` occurs in the normalised text (substring of a word start). */
export function mentions(normText: string, list: readonly string[]): boolean {
  return list.some((k) => {
    const i = normText.indexOf(k);
    if (i < 0) return false;
    // Match at a word start (or after a one-letter Arabic prefix و/ب/ل/ف/ك) to avoid mid-word hits.
    const before = normText.slice(Math.max(0, i - 2), i);
    return i === 0 || /\s$/.test(before) || /\s[وبلفك]$/.test(before) || (i === 1 && /^[وبلفك]$/.test(before));
  });
}
