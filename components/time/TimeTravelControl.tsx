"use client";

import { useId, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { timeTravelQuery, type TimeMode } from "@/lib/memory/asof";
import type { Locale } from "@/lib/i18n/config";
import { addDays, daysBetween, fill, fmtDay } from "@/components/evolution/format";

export type TimeTravelLabels = {
  legend: string;
  recorded: string;
  recordedHint: string;
  valid: string;
  validHint: string;
  date: string;
  slider: string;
  now: string;
  readingNow: string;
  readingRecorded: string;
  readingValid: string;
  updating: string;
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The canonical time-travel control (reused by Brain, Evolution, Assistant).
 * State lives in the URL (?mode=recorded|valid&at=YYYY-MM-DD — lib/memory/asof.ts), so server
 * components read the same point and every view is linkable. Other search params are kept,
 * except the feed cursor `before`, which belongs to a specific point in time.
 *
 * Props:
 *  - mode/at: the values the server parsed with parseTimeTravel (at = null means "now");
 *  - min: first day of the user's history (YYYY-MM-DD, UTC); max: today (UTC);
 *  - marks: UTC days with recorded changes (decorative ticks on the track).
 * Keyboard: native radios, date input and range slider; the slider commits on key/pointer release.
 */
export function TimeTravelControl({
  locale,
  mode,
  at,
  min,
  max,
  marks = [],
  labels: L,
}: {
  locale: Locale;
  mode: TimeMode;
  at: string | null;
  min: string;
  max: string;
  marks?: string[];
  labels: TimeTravelLabels;
}) {
  const uid = useId();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  // Local draft while the user drags/types; reset whenever the URL (props) changes.
  const [seen, setSeen] = useState({ mode, at });
  const [draft, setDraft] = useState<{ mode: TimeMode; day: string | null } | null>(null);
  if (seen.mode !== mode || seen.at !== at) {
    setSeen({ mode, at });
    setDraft(null);
  }
  const cur = draft ?? { mode, day: at };

  const start = min <= max ? min : max;
  const span = Math.max(daysBetween(start, max), 0);
  const day = cur.day ?? max;
  const index = Math.min(Math.max(daysBetween(start, day), 0), span);

  function commit(next: { mode: TimeMode; day: string | null }) {
    setDraft(next);
    const params = new URLSearchParams(searchParams.toString());
    params.delete("mode");
    params.delete("at");
    params.delete("before");
    for (const [k, v] of new URLSearchParams(timeTravelQuery({ mode: next.mode, at: next.day }))) params.set(k, v);
    const qs = params.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  const clampDay = (d: string) => (d < start ? start : d > max ? max : d);
  const reading = !cur.day
    ? L.readingNow
    : fill(cur.mode === "recorded" ? L.readingRecorded : L.readingValid, { date: fmtDay(cur.day, locale) });
  const pct = (d: string) => (span === 0 ? 0 : (Math.min(Math.max(daysBetween(start, d), 0), span) / span) * 100);

  return (
    <section className="tt" aria-labelledby={`${uid}-legend`} aria-busy={pending || undefined}>
      <fieldset className="tt-modes">
        <legend id={`${uid}-legend`} className="label">
          {L.legend}
        </legend>
        {(["recorded", "valid"] as const).map((m) => (
          <label key={m} className="tt-mode">
            <input
              type="radio"
              name={`${uid}-mode`}
              value={m}
              checked={cur.mode === m}
              onChange={() => (cur.day ? commit({ mode: m, day: cur.day }) : setDraft({ mode: m, day: null }))}
            />
            <span className="tt-mode-name">{m === "recorded" ? L.recorded : L.valid}</span>
            <span className="tt-mode-hint">{m === "recorded" ? L.recordedHint : L.validHint}</span>
          </label>
        ))}
      </fieldset>

      <div className="tt-axis">
        <label htmlFor={`${uid}-range`} className="sr-only">
          {L.slider}
        </label>
        <div className="tt-track">
          <span className="tt-line" aria-hidden="true" />
          {marks
            .filter((d) => d >= start && d <= max)
            .map((d) => (
              <span key={d} className="tt-mark" data-past={cur.day && d > cur.day ? "0" : "1"} style={{ insetInlineStart: `${pct(d)}%` }} aria-hidden="true" />
            ))}
          <input
            id={`${uid}-range`}
            className="tt-range"
            type="range"
            min={0}
            max={span}
            step={1}
            value={index}
            disabled={span === 0}
            aria-valuetext={cur.day ? fmtDay(day, locale) : L.readingNow}
            onChange={(e) => setDraft({ mode: cur.mode, day: addDays(start, Number(e.target.value)) })}
            onPointerUp={() => cur.day !== at && commit({ mode: cur.mode, day: cur.day })}
            onKeyUp={(e) => {
              if (e.key.startsWith("Arrow") || ["Home", "End", "PageUp", "PageDown"].includes(e.key)) {
                if (cur.day !== at || cur.mode !== mode) commit({ mode: cur.mode, day: cur.day });
              }
            }}
          />
        </div>
        {/* Follows the document direction, like the range input: earliest at the inline start. */}
        <div className="tt-ends label" aria-hidden="true">
          <span suppressHydrationWarning>{fmtDay(start, locale)}</span>
          <span suppressHydrationWarning>{fmtDay(max, locale)}</span>
        </div>
      </div>

      <div className="tt-row">
        <div className="field tt-date">
          <label htmlFor={`${uid}-date`} className="label">
            {L.date}
          </label>
          <input
            id={`${uid}-date`}
            className="field-control latin"
            type="date"
            aria-describedby={`${uid}-reading`}
            min={start}
            max={max}
            value={cur.day ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return commit({ mode: cur.mode, day: null });
              if (DAY_RE.test(v)) commit({ mode: cur.mode, day: clampDay(v) });
            }}
          />
        </div>
        <button type="button" className="btn btn-line" onClick={() => commit({ mode: cur.mode, day: null })} disabled={!cur.day}>
          {L.now}
        </button>
      </div>

      {/* Also the date input's description: it names the chosen day in the page locale, which the
          native input (drawn in the browser's locale) may not. */}
      <p id={`${uid}-reading`} className="tt-reading" role="status" aria-live="polite">
        <span suppressHydrationWarning>{reading}</span>
        {pending && <span className="muted"> · {L.updating}</span>}
      </p>
    </section>
  );
}
