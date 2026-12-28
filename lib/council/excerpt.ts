import type { PackItem } from "./prompts.ts";

/**
 * Question-focused excerpt (light council): the window of `chars` characters of `text` that
 * contains the most distinct question terms, cut at word boundaries. Deterministic, no model, and
 * always a verbatim substring of the original, so quoted evidence still verifies against the record.
 */
const STRIP = /[ً-ٰٟـ]/g;
const PREFIX = /^(?:وال|بال|كال|فال|لل|ال|و)(?=[ء-ي]{3,})/;

export function questionTerms(question: string): string[] {
  const words = question.toLowerCase().replace(STRIP, "").split(/[^\p{L}\p{N}]+/u);
  const terms = words.map((w) => w.replace(PREFIX, "")).filter((w) => w.length >= 3);
  return [...new Set(terms)].slice(0, 24);
}

export function focusExcerpt(text: string, question: string, chars: number): string {
  if (text.length <= chars) return text;
  const lower = text.toLowerCase();
  const terms = lower.length === text.length ? questionTerms(question) : [];
  const hits: { at: number; term: number }[] = [];
  terms.forEach((t, term) => {
    for (let i = lower.indexOf(t); i !== -1 && hits.length < 2000; i = lower.indexOf(t, i + t.length)) hits.push({ at: i, term });
  });
  let start = 0;
  if (hits.length) {
    let best = -1;
    for (const h of hits) {
      const s = Math.max(0, Math.min(h.at - Math.floor(chars / 4), text.length - chars));
      const score = new Set(hits.filter((x) => x.at >= s && x.at < s + chars).map((x) => x.term)).size;
      if (score > best || (score === best && s < start)) [best, start] = [score, s];
    }
  }
  let a = start;
  let b = Math.min(text.length, start + chars);
  if (a > 0) {
    const sp = text.slice(a, a + 40).search(/\s/);
    if (sp >= 0) a += sp + 1;
  }
  if (b < text.length) {
    const sp = text.slice(Math.max(a, b - 40), b).search(/\s\S*$/);
    if (sp >= 0) b = Math.max(a, b - 40) + sp;
  }
  return text.slice(a, b).trim();
}

/** Light-council pack: the first `items` evidence items, each cut to its most relevant passage. */
export function focusPack(pack: PackItem[], question: string, bounds: { items: number; chars: number }): PackItem[] {
  return pack.slice(0, bounds.items).map((p) => ({ ...p, text: focusExcerpt(p.text, question, bounds.chars) }));
}
