import Link from "next/link";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { loadGaps } from "@/lib/gaps/service";
import { wordsOf } from "@/lib/gaps/view";
import { context } from "@/lib/memory/service";

/** The first question, as one quiet line on Today. Nothing to ask, or nothing readable: no line. */
export async function HomeQuestion({ locale, t }: { locale: Locale; t: Dictionary }) {
  const ctx = await context();
  const top = await loadGaps(ctx).then((r) => r.gaps[0], () => undefined);
  if (!top) return null;
  return (
    <ul className="home-signals home-question" aria-label={t.gaps.home.label}>
      <li>
        <span className="label">{t.gaps.home.label}</span>
        <span className="home-signal-body" dir="auto">{wordsOf(top, t, locale).question}</span>
        <Link href={`/${locale}/questions`} className="home-signal-go">{t.gaps.home.go}</Link>
      </li>
    </ul>
  );
}
