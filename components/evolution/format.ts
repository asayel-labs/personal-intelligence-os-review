// Formatting shared by Evolution / Memory screens (server and client). Dates are shown in UTC,
// matching the UTC-day convention of the time-travel URL (lib/memory/asof.ts).
import { dateLocale, dirOf, type Locale } from "@/lib/i18n/config";

export function fmtDay(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(dateLocale[locale], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));
}

export function fmtInstant(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(dateLocale[locale], {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC", // same day convention as fmtDay; the hour and zone name are noise to the reader
  }).format(new Date(iso));
}

/** "from → to" arrow in reading order: arrows are not mirrored by the bidi algorithm. */
export function arrow(locale: Locale): string {
  return dirOf(locale) === "rtl" ? "←" : "→";
}

export function fmtNumber(n: number, locale: Locale): string {
  return new Intl.NumberFormat(dateLocale[locale]).format(n);
}

/** "{n} memories" → "3 memories". Unknown keys become empty. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}

export const todayUTC = () => new Date().toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Month and year only (time layers, rings). */
export function fmtMonth(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(dateLocale[locale], { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));
}
