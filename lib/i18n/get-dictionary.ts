import "server-only";
import { lang } from "next/root-params";
import { notFound } from "next/navigation";
import { cookies, headers } from "next/headers";
import { defaultLocale, isActiveLocale, isLocale, LOCALE_COOKIE, type Locale } from "./config";

const dictionaries = {
  ar: () => import("./dictionaries/ar").then((m) => m.default),
  en: () => import("./dictionaries/en").then((m) => m.default),
};

export async function getLocale(): Promise<Locale> {
  const value = await lang();
  if (!isActiveLocale(value)) notFound();
  return value;
}

/**
 * Locale inside a Server Action, where next/root-params is unavailable: the path of the page
 * that submitted the action (Referer, same-origin only), then the saved language cookie, then Arabic.
 */
export async function getActionLocale(): Promise<Locale> {
  const h = await headers();
  const referer = h.get("referer");
  const host = h.get("host");
  if (referer && host) {
    try {
      const url = new URL(referer);
      const first = url.pathname.split("/")[1];
      if (url.host === host && isLocale(first)) return first;
    } catch {
      // ignore malformed referer
    }
  }
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(saved) ? saved : defaultLocale;
}

export async function getDictionary() {
  return dictionaries[await getLocale()]();
}

/** The dictionary inside a Server Action (see getActionLocale). */
export async function getActionDictionary() {
  return dictionaries[await getActionLocale()]();
}

export type Dictionary = Awaited<ReturnType<typeof getDictionary>>;
