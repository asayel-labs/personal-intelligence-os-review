"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { changedOnly, diffWords, type Seg } from "@/lib/diff/text";
import { journeyStepAction, type JourneyVersion } from "@/lib/memory/read-actions";
import type { Locale } from "@/lib/i18n/config";
import { cleanTitle } from "@/lib/text/brief";
import { fill, fmtDay } from "./format";

export type JourneySheet = { versionId: string; memoryId: string; title: string; change: string; versionNo: number; kind: string | null };
export type JourneyDay = { day: string; sheets: JourneySheet[] };
export type JourneyLabels = {
  corridor: string;
  before: string;
  now: string;
  full: string;
  step: string;
  prev: string;
  next: string;
  first: string;
  open: string;
  loading: string;
  failed: string;
  more: string;
  textSame: string;
  recorded: string;
  valid: string;
  reason: string;
  change: Record<string, string>;
  kind: Record<string, string>;
  /** "from {from} until {to}" for a closed valid period. */
  fromTo: string;
  origin: { user: string; approved_proposal: string; system: string; channel: Record<string, string> };
};

const STACK = 4; // sheets drawn per day before "+n"

/**
 * The knowledge journey: a corridor of days, each a small stack of the sheets recorded
 * that day, threaded together in time. Choosing a sheet opens it below: what was there before and
 * what is there now — only the changed words, verbatim — with the memory's versions one step apart.
 * The full text is one fold away. Reads only (journeyStepAction, RLS); nothing here writes.
 */
export function Journey({ days, locale, labels: L }: { days: JourneyDay[]; locale: Locale; labels: JourneyLabels }) {
  const ordered = useMemo(() => [...days].reverse(), [days]); // oldest first: time runs with the reading direction
  const first = days[0]?.sheets[0] ?? null;
  const [pick, setPick] = useState<{ memoryId: string; versionId: string } | null>(first ? { memoryId: first.memoryId, versionId: first.versionId } : null);
  const [data, setData] = useState<{ versions: JourneyVersion[]; at: number; key: string } | null>(null);
  const [error, setError] = useState(false);
  const [pending, start] = useTransition();
  const corridor = useRef<HTMLOListElement | null>(null);
  const kindOf = useMemo(() => new Map(days.flatMap((d) => d.sheets.map((s) => [s.memoryId, s.kind] as const))), [days]);

  // Open on the present: the corridor starts scrolled to its newest end.
  useEffect(() => {
    const el = corridor.current;
    if (!el) return;
    el.scrollLeft = getComputedStyle(el).direction === "rtl" ? -el.scrollWidth : el.scrollWidth;
  }, []);

  useEffect(() => {
    if (!pick) return;
    let live = true;
    start(async () => {
      const r = await journeyStepAction(pick);
      if (!live) return;
      if (r.ok) {
        setData({ versions: r.versions, at: r.at, key: `${pick.memoryId}:${r.versions[r.at].id}` });
        setError(false);
      } else setError(true);
    });
    return () => {
      live = false;
    };
  }, [pick]);

  const cur = data ? data.versions[data.at] : null;
  const prev = data && data.at > 0 ? data.versions[data.at - 1] : null;
  const segs = useMemo(() => (cur && prev && cur.content != null && prev.content != null ? changedOnly(diffWords(prev.content, cur.content).ops) : null), [cur, prev]);
  const step = (d: number) => {
    if (!data || !pick) return;
    const v = data.versions[data.at + d];
    if (v) setPick({ memoryId: pick.memoryId, versionId: v.id });
  };

  return (
    <div className="journey">
      <ol className="journey-corridor" ref={corridor} aria-label={L.corridor}>
        {ordered.map((d) => (
          <li key={d.day} className="journey-day">
            <p className="journey-date label">{fmtDay(d.day, locale)}</p>
            <ul className="journey-stack" data-n={Math.min(d.sheets.length, STACK)}>
              {d.sheets.slice(0, STACK).map((s, i) => (
                <li key={s.versionId} style={{ ["--i" as string]: i }}>
                  <button
                    type="button"
                    className="journey-sheet"
                    data-change={s.change}
                    aria-pressed={pick?.versionId === s.versionId}
                    onClick={() => setPick({ memoryId: s.memoryId, versionId: s.versionId })}
                  >
                    <span className="journey-sheet-change">{L.change[s.change] ?? s.change}</span>
                    <span className="journey-sheet-title" dir="auto">
                      {s.title}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {d.sheets.length > STACK && (
              <details className="journey-more">
                <summary>{fill(L.more, { n: d.sheets.length - STACK })}</summary>
                <ul>
                  {d.sheets.slice(STACK).map((s) => (
                    <li key={s.versionId}>
                      <button type="button" className="btn btn-quiet" aria-pressed={pick?.versionId === s.versionId} onClick={() => setPick({ memoryId: s.memoryId, versionId: s.versionId })}>
                        <bdi>{s.title}</bdi>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ol>

      <section className="journey-panel paper" aria-live="polite" aria-busy={pending}>
        {error && <p className="muted">{L.failed}</p>}
        {!error && !cur && <p className="muted">{L.loading}</p>}
        {!error && cur && data && (
          <div key={data.key} className="journey-page">
            <header className="journey-head">
              <p className="label">
                {L.change[cur.change] ?? cur.change}
                {pick && kindOf.get(pick.memoryId) ? ` · ${L.kind[kindOf.get(pick.memoryId)!] ?? ""}` : ""} · {fill(L.step, { n: data.at + 1, total: data.versions.length })}
              </p>
              <h2 className="display display-sm" dir="auto">
                {cleanTitle(cur.title, locale) || "—"}
              </h2>
              <nav className="journey-steps" aria-label={L.step.replace("{n}", "").replace("{total}", "")}>
                <button type="button" className="btn btn-quiet" disabled={data.at === 0 || pending} onClick={() => step(-1)}>
                  {L.prev}
                </button>
                <button type="button" className="btn btn-quiet" disabled={data.at === data.versions.length - 1 || pending} onClick={() => step(1)}>
                  {L.next}
                </button>
              </nav>
            </header>
            {cur.reason && (
              <p className="journey-reason" dir="auto">
                <span className="sr-only">{L.reason}: </span>
                {cur.reason}
              </p>
            )}
            <p className="journey-times">
              <span>
                {cur.validTo
                  ? fill(L.fromTo, { from: fmtDay(cur.validFrom, locale), to: fmtDay(cur.validTo, locale) })
                  : fill(L.valid, { date: fmtDay(cur.validFrom, locale) })}
              </span>
              <span>{fill(L.recorded, { date: fmtDay(cur.recordedAt, locale) })}</span>
              <span className="origin" data-origin={cur.provenance}>
                {L.origin[cur.provenance]}
                {cur.provenance === "approved_proposal" && cur.origin !== "user" && L.origin.channel[cur.origin] ? ` · ${L.origin.channel[cur.origin]}` : ""}
              </span>
            </p>

            {prev ? (
              segs && (segs.before.some((s) => s.mark === "changed") || segs.after.some((s) => s.mark === "changed")) ? (
                <div className="journey-diff">
                  <Side label={L.before} segs={segs.before} tone="before" />
                  <Side label={L.now} segs={segs.after} tone="now" />
                </div>
              ) : (
                <p className="muted">{L.textSame}</p>
              )
            ) : (
              <p className="muted">{L.first}</p>
            )}

            <details className="fold journey-full">
              <summary>{L.full}</summary>
              <p className="journey-full-text" dir="auto">
                {cur.content ?? "—"}
              </p>
            </details>
            <p>
              <Link className="btn btn-line" href={`/${locale}/memories/${pick!.memoryId}?v=${cur.id}#v-${cur.id}`}>
                {L.open}
              </Link>
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function Side({ label, segs, tone }: { label: string; segs: Seg[]; tone: "before" | "now" }) {
  return (
    <div className="journey-side" data-tone={tone}>
      <p className="label">{label}</p>
      <p className="journey-side-text" dir="auto">
        {segs.map((s, i) =>
          s.mark === "changed" ? (
            tone === "before" ? <del key={i}>{s.text}</del> : <ins key={i}>{s.text}</ins>
          ) : s.mark === "gap" ? (
            <span key={i} className="journey-gap" aria-hidden="true">
              {s.text}
            </span>
          ) : (
            <span key={i}>{s.text}</span>
          ),
        )}
      </p>
    </div>
  );
}
