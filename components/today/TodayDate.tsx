"use client";

import { useSyncExternalStore } from "react";
import { dateLocale, type Locale } from "@/lib/i18n/config";

// Rendered on the client so the date follows the user's own timezone (not the build server's).
const subscribe = () => () => {};

export function TodayDate({ locale, fallback }: { locale: Locale; fallback: string }) {
  const text = useSyncExternalStore(
    subscribe,
    () =>
      new Intl.DateTimeFormat(dateLocale[locale], {
        weekday: "long",
        day: "numeric",
        month: "long",
      }).format(new Date()),
    () => fallback,
  );
  return <time suppressHydrationWarning>{text}</time>;
}
