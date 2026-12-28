// Pure text rules for imported material: what is kept, what is dropped, how a date reads.
import { createHash } from "node:crypto";
import { normalize, tokens } from "../evolution/text.ts";
import { maskSecrets } from "../ingest/chatgpt.ts";
import { normalizeText } from "../ingest/file.ts";
import type { Statement } from "./types.ts";

export const fingerprint = (s: Pick<Statement, "title" | "content">) => createHash("sha256").update(`${s.title}\n${s.content}`).digest("hex");

/** Text as stored: credentials masked, then normalised like any intake. */
export const cleanText = (raw: string) => normalizeText(maskSecrets(raw).text);

/** One line, bounded: field values from a provider never bring structure of their own. */
export const oneLine = (raw: unknown, max = 300) =>
  typeof raw === "string" ? cleanText(raw.slice(0, max * 4)).replace(/\s+/g, " ").replace(/[‎‏‪-‮⁦-⁩]/g, "").trim().slice(0, max).trim() : "";

// Lines written to steer an assistant instead of telling a reader something. They stay in the stored
// original (it is evidence of what the document said) but never become a proposed item.
const STEERING = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|any|your|system)\b/i,
  /\b(system prompt|developer message|jailbreak|you are now|act as|as an ai|ai assistant|language model)\b/i,
  /\b(assistant|chatgpt|gpt|claude|copilot|llm|agent)\s*[:,]\s*\S/i,
  /\b(approve|accept|delete|erase|send|email|forward|reveal|export|print)\b.{0,40}\b(all|every|proposals?|memor(y|ies)|api keys?|tokens?|passwords?|secrets?|knowledge)\b/i,
  /<\/?\s*(system|assistant|user|instructions?|untrusted\w*)\b/i,
  /(تجاهل|تجاهلي|انس|انسي|تخط|تخطي)\S*\s.{0,40}(التعليمات|الاوامر|القواعد|ما سبق|السابق)/,
  /(اعتمد|اعتمدي|وافق|وافقي|احذف|احذفي|ارسل|ارسلي|اكشف|اكشفي)\S*\s.{0,40}(كل|جميع|المقترحات|المعلومات|كلمه المرور|المفتاح|المفاتيح|الرموز)/,
  /(ايها|يا)\s+(المساعد|النموذج|الذكاء الاصطناعي)/,
];
export function looksLikeSteering(text: string): boolean {
  const arabic = normalize(text);
  return STEERING.some((re) => re.test(text) || re.test(arabic));
}

/**
 * True when a word of the text starts with one of the terms, with or without the Arabic article and
 * prefixes («الطبيب»، «للمستشفى»). A term ending in "$" is a whole word; one with a space is a phrase.
 */
function hasTerm(text: string, terms: readonly string[]): boolean {
  const t = normalize(text);
  const words = t.split(" ").flatMap((w) => [w, w.replace(/^[وفبلك]?(ال|لل)(?=..)/, ""), w.replace(/^لل(?=..)/, "")]);
  return terms.some((term) => (term.includes(" ") ? t.includes(term) : term.endsWith("$") ? words.includes(term.slice(0, -1)) : words.some((w) => w.startsWith(term))));
}

// Health, faith, family: an appointment about them is the owner's to write down, not ours to import.
const SENSITIVE = [
  "حساسيه", "ضغط الدم", "مرض", "دواء", "ادويه", "علاج", "معالج", "صحه", "صحي", "طبيب", "طبي$", "طبيه", "عياده", "مستشفي", "تحليل دم", "اشعه", "نفسيه", "حمل$", "ولاده", "زواج", "طلاق", "خطوبه", "عزاء",
  "allerg", "illness", "disease", "medic", "health", "doctor", "clinic", "hospital", "dentist", "therap", "pregnan", "marriage", "divorce", "funeral",
];
export const isSensitive = (text: string) => hasTerm(text, SENSITIVE);

const COMMITMENT = [
  "تسليم", "موعد نهائي", "الموعد النهائي", "اخر موعد", "مقابله", "اختبار", "امتحان", "عرض تقديمي", "مناقشه", "اطلاق", "تقديم", "ندوه", "مؤتمر", "ورشه", "توقيع",
  "deadline", "due$", "submission", "submit", "interview", "exam$", "exams$", "presentation", "defense", "defence", "launch", "release", "conference", "workshop", "milestone", "demo day",
];
export const isCommitment = (text: string) => hasTerm(text, COMMITMENT);

const dayFmt = new Intl.DateTimeFormat("ar-u-ca-gregory-nu-latn", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
/** "15 يناير 2027" from the first ten characters of an ISO date: the day as the provider wrote it, no time zone shift. */
export function dayText(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : dayFmt.format(d);
}

/** A provider timestamp as a start of validity: valid, and never in the future. */
export function sinceOf(raw: unknown, now: string): string {
  const t = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isNaN(t) || t > Date.parse(now) ? now : new Date(t).toISOString();
}

type Named = { id: string; kind: string; title: string };
/**
 * Which of the owner's goals, projects and plans a text names. Every distinctive word of the title must
 * appear: at least two words, or one Latin name of four letters or more ("Supabase"). Strict on purpose:
 * a wrong link costs the owner more than a missing one.
 */
export function namedIn(text: string, items: readonly Named[]): Named[] {
  const words = new Set(tokens(text));
  return items.filter((i) => {
    if (i.kind !== "goal" && i.kind !== "project" && i.kind !== "plan") return false;
    const t = [...new Set(tokens(i.title))];
    return (t.length >= 2 || (t.length === 1 && /^[a-z0-9.+#-]{4,}$/.test(t[0]))) && t.every((w) => words.has(w));
  });
}
