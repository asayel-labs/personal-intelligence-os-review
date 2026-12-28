// Lexical query for natural-language questions (pure). websearch_to_tsquery ANDs every word, so a
// question almost never matches a note verbatim; we OR the meaningful words instead and let
// ts_rank (and RRF with the vector ranking) reward items that match more of them. A named concept
// (glossary.ts) becomes one unit — its phrases in both languages — instead of its separate words.
import { conceptTerms, conceptsIn, searchNorm } from "./glossary.ts";

const STOP = new Set([
  // English
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "are", "was", "were", "be", "been", "do", "does", "did",
  "what", "who", "whom", "when", "where", "why", "how", "which", "my", "me", "i", "you", "your", "it", "its", "this", "that", "these",
  "those", "at", "by", "from", "about", "as", "should", "would", "could", "can", "will", "has", "have", "had", "not", "no",
  // Arabic (common function words; the "simple" text search configuration has no Arabic stemming)
  "في", "من", "على", "إلى", "الى", "عن", "مع", "هل", "ما", "ماذا", "متى", "أين", "اين", "كيف", "لماذا", "من", "هو", "هي", "هذا", "هذه",
  "ذلك", "تلك", "التي", "الذي", "أن", "ان", "إن", "أو", "او", "و", "لا", "لم", "لن", "قد", "كان", "كانت", "يكون", "كل", "أي", "اي",
  "عند", "بعد", "قبل", "حتى", "أم", "ام", "أني", "اني", "ألا", "لي", "لك", "أنا", "انا", "نحن",
  // Colloquial request words ("give me", "I want", "what", "about me") carry no topic.
  "عطني", "اعطني", "أعطني", "ابي", "أبي", "ابغى", "أبغى", "ودي", "وش", "ايش", "إيش", "شو", "عني", "عنّي", "لو", "سمحت",
]);

/** The question's meaningful words, in order (function words and an attached "و" removed). */
export function meaningfulWords(question: string): string[] {
  return question
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => w.replace(/^و(?=\p{L}{3,})/u, "")) // Arabic conjunction prefix "و" on longer words
    .filter((w) => w.length >= 2 && !STOP.has(w));
}

/** search_knowledge accepts 1000 characters; whole terms only. */
const joinTerms = (terms: string[]) => {
  let out = "";
  for (const t of terms) {
    if (out && out.length + t.length + 4 > 950) break;
    out = out ? `${out} or ${t}` : t;
  }
  return out.slice(0, 1000);
};

// 24 terms: at 12, a decision question of two clauses lost its second half, and with it the very
// decision it named (council evaluation).
export function lexicalQuery(question: string, maxTerms = 24): string {
  const words = meaningfulWords(question);
  const concepts = conceptsIn(question);
  if (concepts.length) {
    const consumed = new Set(concepts.flatMap((c) => c.consumed));
    const rest = words.filter((w) => !consumed.has(searchNorm(w)));
    return joinTerms([...new Set([...concepts.flatMap((c) => conceptTerms(c.concept)), ...rest])].slice(0, maxTerms + 8));
  }
  const unique = [...new Set(words)].slice(0, maxTerms);
  if (unique.length <= 1) return unique[0] ?? question.trim().slice(0, 200);
  return joinTerms(unique);
}
