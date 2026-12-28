import type { ReactNode } from "react";

/** A feature name: Arabic (plain for assistive tech, `display` with tatweel for the eye) + English term. */
export type Term = { plain: string; display: string; en: string };

/**
 * Page header. With `term` the heading is the Arabic feature name, the eyebrow carries its
 * English term once, and `title` becomes the one-line purpose under it. Tatweel is visual only:
 * assistive tech reads the plain name.
 */
export function PageHeader({
  eyebrow,
  term,
  title,
  lede,
  aside,
}: {
  eyebrow?: string;
  term?: Term;
  title: ReactNode;
  lede?: string;
  aside?: ReactNode;
}) {
  return (
    <header className="page-head enter">
      <p className="page-eyebrow">
        {term ? (
          <span className="label latin" lang="en">
            {term.en}
          </span>
        ) : (
          <span className="label">{eyebrow}</span>
        )}
        {aside}
      </p>
      {term ? (
        <>
          <h1 className="display display-md">
            <span aria-hidden="true">{term.display}</span>
            <span className="sr-only">{term.plain}</span>
          </h1>
          <p className="lede">{title}</p>
        </>
      ) : (
        <>
          <h1 className="display display-md">{title}</h1>
          {lede && <p className="lede">{lede}</p>}
        </>
      )}
    </header>
  );
}
