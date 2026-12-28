// Short, readable wording for stored text. Pure and deterministic: no model, and nothing is written.
// Imported items keep their source marks ("[موقع-EN]", "[ChatGPT K-12 · رسالة 9f…]"), both languages and
// field labels in one content. That text stays as it was recorded; a screen shows this reading of it and
// keeps the recorded wording one press away.
import { coverage, tokens } from "../evolution/text.ts";

export type Lang = "ar" | "en";

const AR = /[\u0621-\u064A]/g;
const LAT = /[A-Za-z]/g;
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;
/** The language a piece of text is written in; null when it has no letters. Names inside a sentence do not decide. */
export function langOf(s: string): Lang | null {
  const [a, l] = [count(s, AR), count(s, LAT)];
  return a + l === 0 ? null : a * 2 >= l ? "ar" : "en";
}

// Marks a source leaves: the site and its language, LinkedIn, or a conversation and its message.
const MARK = /\s*\[(?:[^\][]*(?:موقع|رسالة|LinkedIn|ChatGPT|Claude)[^\][]*|(?:AR|EN))\]/giu;
const CROSS_REF = /\s*\((?:يطابقه|يطابق|انظر|see)\s+[A-Z]-\d+[^)]*\)/giu;
const unmark = (s: string) => s.replace(MARK, "").replace(CROSS_REF, "").replace(/\s+([.،,:؛])/g, "$1").trim();
const unquote = (s: string) => s.replace(/^[«“"]\s*/u, "").replace(/\s*[»”"]([.،]?)$/u, "$1").trim();

/** "منبر — مساعد للفرق (Minbar — Team Assistant)" → one language, the reader's when there is a choice. */
export function cleanTitle(title: string | null | undefined, lang: Lang): string {
  const t = unmark(title ?? "");
  const m = /^(.*\S)\s*\(([^()]+)\)$/u.exec(t);
  if (!m) return t || (title ?? "").trim();
  const [, head, inside] = m;
  // Only a translation is dropped: a short Latin note ("QR", "ERP") is information, not a repeat.
  if (langOf(head) !== "ar" || count(inside, AR) > 0 || inside.trim().split(/\s+/).length < 2) return t;
  return lang === "en" ? inside.trim() : head;
}

// "الوصف: …" says what a thing is; the other labels are the record's own fields.
const DESCRIBES = /^(?:الوصف|وصف|description|about)\b/iu;
const DESCRIBES_AR = /^(?:الوصف|وصف)(?=\s|:|$)/u;
const FIELD = /^(?:التصنيف|الشارة|التقنيات|الوسوم|المصدر|الرابط|الحل|المشكلة|الهدف|category|badge|tags|stack|tech(?:nologies)?|source|link|url|problem|solution)(?:\s*\([^)]*\))?\s*:/iu;
// A mention with no definition: the record says so itself, and it describes nothing.
const UNDEFINED = /^ورد(?:ت)? في .*دون تعريف مستقل/u;
const DATED = /^[-•*]\s*(\d{4}-\d{2}(?:-\d{2})?)\s*[·:—-]\s*(.+)$/u;
const MONTH = "(?:يناير|فبراير|مارس|أبريل|مايو|يونيو|يوليو|أغسطس|سبتمبر|أكتوبر|نوفمبر|ديسمبر|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
/** Only a period ("سبتمبر 2023 – مارس 2025"): the screen shows dates in their own place. */
const PERIOD = new RegExp(`^(?:${MONTH}|\\d{4}|حتى الآن|حتى اليوم|present|to|من|إلى|[\\s–—-])+$`, "iu");

type Line = { text: string; at: string | null; describes: boolean; field: boolean };
function linesOf(content: string): Line[] {
  return content.split(/\n+/).flatMap((raw): Line[] => {
    const d = DATED.exec(raw.trim());
    const line = unmark(d ? d[2] : raw.trim().replace(/^[-•*]\s+/, ""));
    if (!line || UNDEFINED.test(line) || PERIOD.test(line)) return [];
    const describes = DESCRIBES_AR.test(line) || DESCRIBES.test(line);
    const field = !describes && FIELD.test(line);
    const body = describes ? line.replace(/^[^:]{1,40}:\s*/u, "") : line;
    return [{ text: unquote(body), at: d?.[1] ?? null, describes, field }];
  });
}

/** Whole sentences up to `max`; a single long one is cut at a word. */
export function firstSentences(text: string, max: number): { text: string; cut: boolean } {
  const t = text.trim();
  if (t.length <= max) return { text: t, cut: false };
  let out = "";
  for (const s of t.match(/[^.!؟?\n]+(?:[.!؟?]+(?=\s|$)|\n|$)|[.!؟?]+/gu) ?? []) {
    if ((out + s).trim().length > max) break;
    out += s;
  }
  if (out.trim().length >= Math.min(40, max / 2)) return { text: out.trim(), cut: true };
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return { text: `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`, cut: true };
}

export type Brief = { text: string; /** The recorded wording says more, or says it differently. */ more: boolean };

/**
 * What an item says, briefly and in one language. Text written plainly passes through untouched.
 * Empty when the record holds nothing beyond its title: a screen then says less instead of repeating.
 */
export function brief(content: string | null | undefined, opts: { lang: Lang; title?: string | null; max?: number }): Brief {
  const raw = (content ?? "").trim();
  const max = opts.max ?? 220;
  let lines = linesOf(raw);
  if (lines.some((l) => l.describes)) lines = lines.filter((l) => l.describes);
  else if (lines.some((l) => !l.field)) lines = lines.filter((l) => !l.field);
  // The same thing in two languages is said once, in the reader's.
  const langs = new Set(lines.map((l) => langOf(l.text)));
  if (langs.has("ar") && langs.has("en")) lines = lines.filter((l) => langOf(l.text) === opts.lang);
  // Dated notes: the latest two say where it stands.
  if (lines.length > 2 && lines.every((l) => l.at)) lines = [...lines].sort((a, b) => b.at!.localeCompare(a.at!)).slice(0, 2);
  const title = opts.title ?? "";
  const label = cleanTitle(title, "ar");
  const texts: string[] = [];
  for (const l of lines) {
    // "القيم والمبادئ: الصدق، …" under the title «القيم والمبادئ».
    const t = label && l.text.startsWith(`${label}:`) ? l.text.slice(label.length + 1).trim() : l.text;
    if (t && !texts.includes(t)) texts.push(t);
  }
  const joined = texts.map((t, i) => (i < texts.length - 1 && !/[.!؟?:،]$/u.test(t) ? `${t}.` : t)).join(" ");
  const words = tokens(joined).filter((w) => !/^\d+$/.test(w)); // years alone add nothing to a title
  if (!words.length || (title && coverage(words, tokens(title)) >= 0.8)) return { text: "", more: raw !== "" && raw !== title.trim() };
  const s = firstSentences(joined, max);
  return { text: s.text, more: s.cut || s.text !== raw };
}
