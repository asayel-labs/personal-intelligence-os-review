import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import { choicesFor, type Choice } from "./answer";
import { linkTargets } from "./engine";
import { brief, cleanTitle } from "@/lib/text/brief";
import { presentGap } from "./present";
import type { Gap, GapInput } from "./types";

/** A day, or a month when only the month is known. Calendar dates are read as UTC (as everywhere else). */
export function dayWords(locale: Locale) {
  const full = new Intl.DateTimeFormat(dateLocale[locale], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const month = new Intl.DateTimeFormat(dateLocale[locale], { month: "long", year: "numeric", timeZone: "UTC" });
  return (iso: string) => (iso.length === 7 ? month.format(new Date(`${iso}-01`)) : full.format(new Date(iso)));
}
const listWords = (locale: Locale) => { const f = new Intl.ListFormat(locale, { type: "conjunction" }); return (xs: string[]) => f.format(xs); };

export const wordsOf = (g: Gap, t: Dictionary, locale: Locale) => presentGap(g, t.gaps, dayWords(locale), listWords(locale), locale);

export type QuestionView = {
  fingerprint: string; question: string; why: string; affects: string | null; helps: string;
  basis: { memoryId: string; title: string; excerpt: string; recorded: string }[];
  choices: Choice[]; targets: { id: string; title: string; near: boolean }[]; hasItem: boolean;
};

export function questionView(g: Gap, input: GapInput, t: Dictionary, locale: Locale): QuestionView {
  const day = dayWords(locale);
  return {
    fingerprint: g.fingerprint, ...wordsOf(g, t, locale),
    basis: g.basis.map((b) => ({ memoryId: b.memoryId, title: cleanTitle(b.title, locale), excerpt: brief(b.content, { lang: locale, title: b.title, max: 160 }).text, recorded: t.gaps.recorded.replace("{date}", day(b.touchedAt)) })),
    choices: choicesFor(g),
    targets: g.type === "unserved_goal" && g.item ? linkTargets(input, g.item.memoryId).map(({ item, near }) => ({ id: item.memoryId, title: cleanTitle(item.title, locale), near })) : [],
    hasItem: g.item !== null,
  };
}
