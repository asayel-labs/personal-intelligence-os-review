import Link from "next/link";
import type { Locale } from "@/lib/i18n/config";
import type { EvolutionDict } from "@/components/memory/labels";

/** Sub-navigation of Personal Evolution («تحوّلاتي»): the story first, the V1 record beside it (static: safe in the prerendered shell). */
export function EvolutionNav({ current, locale, E }: { current: "story" | "record" | "compare" | "conflicts"; locale: Locale; E: EvolutionDict }) {
  const items = [
    { key: "story", href: `/${locale}/evolution`, label: E.views.story },
    { key: "record", href: `/${locale}/evolution/record`, label: E.views.record },
    { key: "compare", href: `/${locale}/evolution/compare`, label: E.views.compare },
    { key: "conflicts", href: `/${locale}/evolution/conflicts`, label: E.views.conflicts },
  ] as const;
  return (
    <div className="evx-nav">
      <nav aria-label={E.views.label}>
        <ul>
          {items.map((i) => (
            <li key={i.key}>
              <Link href={i.href} className="evx-tab" aria-current={current === i.key ? "page" : undefined}>
                {i.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Link href={`/${locale}/memories/new`} className="btn btn-line">
        {E.newMemory}
      </Link>
    </div>
  );
}

/** The two time axes (ARCHITECTURE §3.1) — behind a small help mark: reference, not the page's focus. */
export function AxesNote({ E }: { E: EvolutionDict }) {
  return (
    <details className="evx-axes">
      <summary className="evx-help">
        <span className="evx-help-mark" aria-hidden="true">
          {E.journey.helpMark}
        </span>
        {E.journey.help}
      </summary>
      <p className="label">{E.axes.label}</p>
      <dl>
        <div>
          <dt className="evx-axis-name">
            <span className="evx-axis-glyph" data-axis="recorded" aria-hidden="true" />
            {E.axes.recordedName}
          </dt>
          <dd>{E.axes.recordedText}</dd>
        </div>
        <div>
          <dt className="evx-axis-name">
            <span className="evx-axis-glyph" data-axis="valid" aria-hidden="true" />
            {E.axes.validName}
          </dt>
          <dd>{E.axes.validText}</dd>
        </div>
      </dl>
      <p className="muted">{E.axes.note}</p>
    </details>
  );
}
