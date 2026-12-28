import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";

export type InboxLabels = DictionaryShape["inbox"];

/** Fills {name} placeholders; numbers use Western digits in both languages (dateLocale). */
export function fmt(template: string, vars: Record<string, string | number>, locale: Locale): string {
  const nf = new Intl.NumberFormat(dateLocale[locale]);
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k];
    return v === undefined ? "" : typeof v === "number" ? nf.format(v) : v;
  });
}

export function fmtDay(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeZone: "UTC" }).format(new Date(iso));
}

/** Label lookup in a string map, falling back to the key itself. */
export function labelOf(map: Record<string, string>, key: string): string {
  return map[key] ?? key;
}
