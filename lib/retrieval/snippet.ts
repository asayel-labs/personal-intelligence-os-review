// A short excerpt for a search result (pure): the sentence around the first matching word, not the
// whole memory. Matching uses the same normalisation as the search index.
import { searchNorm } from "./glossary.ts";

export function excerpt(text: string, query: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const terms = searchNorm(query).split(" ").filter((w) => w.length > 1);
  const words = clean.split(" ");
  let hit = -1;
  for (let i = 0; i < words.length && hit < 0; i++) {
    const w = searchNorm(words[i]);
    if (terms.some((t) => w === t || (t.length > 3 && w.startsWith(t)))) hit = i;
  }
  // Start a few words before the match, on a word boundary; mark cuts with an ellipsis.
  let start = 0;
  if (hit > 6) {
    start = words.slice(0, hit - 4).join(" ").length + 1;
  }
  let piece = clean.slice(start, start + max);
  const lastSpace = piece.lastIndexOf(" ");
  if (start + max < clean.length && lastSpace > max * 0.6) piece = piece.slice(0, lastSpace);
  return `${start > 0 ? "…" : ""}${piece}${start + piece.length < clean.length ? "…" : ""}`;
}
