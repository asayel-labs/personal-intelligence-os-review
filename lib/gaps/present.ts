// The words of a question, filled from the dictionary. Pure: titles, dates and names come from
// the owner's own items; nothing is generated.
import type { DictionaryShape } from "../i18n/dictionaries/ar.ts";
import { cleanTitle, type Lang } from "../text/brief.ts";
import { coverage, tokens } from "../evolution/text.ts";
import { isQuestion } from "./engine.ts";
import type { Gap, Ref } from "./types.ts";

export type GapWords = Pick<DictionaryShape["gaps"], "ask" | "why" | "helps" | "affects">;

/** Titles can be long or carry quotes of their own: kept short inside a sentence. */
export const short = (s: string, n = 70) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

// How an answer says that something is absent. What follows is the thing to ask about.
const ABSENT = [
  /^(?:لا (?:توجد|يوجد|تتوفر|يتوفر)|ليس (?:هناك|لدي)|لم (?:أجد|نجد|يُذكر|يذكر|تُذكر|تذكر|يرد|ترد))\s+(?:(?:في (?:السجل|المعرفة|معرفتك|سجلك)|أي|أية)\s+)*(?:معلومات|معلومة|تفاصيل|بيانات|ذكر|شيء|ما)?\s*(?:(?:مسجلة|مسجل|كافية|محددة|واضحة)\s+)?(?:عن|حول|توضح|يوضح|تحدد|يحدد|تبين|يبين)\s+(.+)$/u,
  /^(?:there (?:is|are) (?:no|nothing)|no|nothing)\s+(?:(?:recorded|stored|clear)\s+)?(?:information|details?|records?|data|mention)?\s*(?:recorded\s+)?(?:about|on|of|showing|explaining)\s+(.+)$/iu,
];
/** "لا توجد معلومات عن ميزانية منبر." → "ميزانية منبر". Null when the words do not name one thing. */
export function missingTopic(text: string): string | null {
  const t = text.trim().replace(/[.،؛]+$/u, "");
  const topic = ABSENT.map((r) => r.exec(t)?.[1]?.trim()).find(Boolean) ?? null;
  return topic && topic.length <= 90 && !/[.؛;]/u.test(topic) && !/^(?:أن|إن|ما|هل|كيف|لماذا|متى|إذا|whether|if|how|why|when)\s/iu.test(topic) ? topic : null;
}

export function presentGap(g: Gap, w: GapWords, day: (iso: string) => string, list: (xs: string[]) => string, lang: Lang = "ar") {
  const name = (s: string, n?: number) => short(cleanTitle(s, lang), n);
  const topic = g.demand ? missingTopic(g.demand.text) : null;
  const vars: Record<string, string> = {
    title: g.item ? name(g.item.title) : "",
    other: g.other ? name(g.other.title) : "",
    topic: topic ?? "",
    date: g.date ? day(g.date) : g.other ? day(g.other.touchedAt) : g.demand ? day(g.demand.at) : "",
    touched: g.item ? day(g.item.touchedAt) : "",
    text: g.demand ? short(g.demand.text, 200) : "",
  };
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
  const own = g.demand && isQuestion(g.demand.text); // a real question is asked again in its own words
  const part = g.type === "asked" && !own && g.item !== null; // what was missing is a statement: ask about the item, quote the statement
  const council = g.demand?.source === "council";
  // The topic often names its item ("ميزانية منبر"); when it does not, the item is said first.
  const named = Boolean(topic && g.item && coverage(tokens(topic), tokens(cleanTitle(g.item.title, lang))) > 0);
  const question = g.type === "asked" && own ? vars.text : fill(part ? (topic ? (named ? w.ask.asked_topic : w.ask.asked_topic_in) : w.ask.asked_part) : w.ask[g.type]);
  const why = fill(g.type !== "asked" ? w.why[g.type] : part ? w.why[council ? "council_part" : "asked_part"] : w.why[council ? "asked_council" : "asked"]);
  const names = g.affects.map((a: Ref) => `«${name(a.title, 50)}»`);
  return { question, why, affects: names.length ? w.affects.replace("{list}", list(names)) : null, helps: w.helps[g.type] };
}
