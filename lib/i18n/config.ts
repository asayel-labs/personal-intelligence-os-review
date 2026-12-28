// Shared by proxy, server and client code. No secrets here.
export const locales = ["ar", "en"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "ar";
/**
 * Locales served to the user (Arabic only, personal system). English stays in the code (it
 * also supplies the English feature names shown beside the Arabic ones) but no route serves it.
 */
export const activeLocales: readonly Locale[] = ["ar"];

export function isActiveLocale(value: string | undefined | null): value is Locale {
  return isLocale(value) && activeLocales.includes(value);
}
export const LOCALE_COOKIE = "pios_lang";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export function isLocale(value: string | undefined | null): value is Locale {
  return value === "ar" || value === "en";
}

export function dirOf(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}

/** Swap the leading /{locale} segment of a pathname. */
export function withLocale(pathname: string, locale: Locale): string {
  const parts = pathname.split("/");
  if (isLocale(parts[1])) parts[1] = locale;
  else parts.splice(1, 0, locale);
  return parts.join("/") || `/${locale}`;
}

/** Plural forms keyed by CLDR category (Arabic uses all six); "other" is the fallback. */
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

/** Picks the CLDR plural form for n in the locale; the caller fills {n}. */
export function pluralForm(forms: PluralForms, n: number, locale: Locale): string {
  return forms[new Intl.PluralRules(locale).select(n)] ?? forms.other;
}

// Gregorian calendar explicitly (plain "ar-SA" would default to Umm al-Qura) and Western digits
// in both languages, matching user content, versions and indices.
export const dateLocale: Record<Locale, string> = {
  ar: "ar-u-ca-gregory-nu-latn",
  en: "en-GB",
};
