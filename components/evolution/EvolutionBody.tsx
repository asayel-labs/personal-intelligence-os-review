import Link from "next/link";
import { EmptyState, EvidenceMark } from "@/components/ui/State";
import { LinkButton } from "@/components/ui/Button";
import { TimeTravelControl } from "@/components/time/TimeTravelControl";
import { parseTimeTravel, timeTravelQuery } from "@/lib/memory/asof";
import { feedQuerySchema } from "@/lib/memory/schemas";
import { changeFeed, context, historySpan, knowledgeAt, openConflictCounts } from "@/lib/memory/service";
import { groupByDay } from "@/lib/memory/timeline";
import type { KnowledgeAtRow } from "@/lib/supabase/types";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { brief, cleanTitle } from "@/lib/text/brief";
import { Period } from "./parts";
import { fill, fmtDay, fmtNumber, todayUTC } from "./format";
import { Journey, type JourneyDay } from "./Journey";
import { AxesNote } from "./EvolutionNav";

type Search = Record<string, string | string[] | undefined>;
const SNAPSHOT_MAX = 80;
const FEED_PAGE = 40; // sheets in the corridor; "older" pages through the rest

/**
 * The knowledge journey: the time control, then the corridor of days (every recorded change
 * as a sheet; choosing one opens "before — now"), then — folded — the full snapshot at the chosen
 * moment. Reads the session and the URL: render inside <Suspense>.
 */
export async function EvolutionBody({ searchParams, locale, t }: { searchParams: Promise<Search>; locale: Locale; t: Dictionary }) {
  const E = t.evolution;
  const sp = await searchParams;
  const tt = parseTimeTravel({ mode: sp.mode, at: sp.at });
  const fq = feedQuerySchema.parse({ type: sp.type, before: sp.before });
  const ctx = await context();

  const [span, feed, snapshot, now, counts] = await Promise.all([
    historySpan(ctx),
    changeFeed(ctx, { limit: FEED_PAGE, before: fq.before, type: fq.type, sys: tt.mode === "recorded" ? tt.asOf.sys : undefined }),
    knowledgeAt(ctx, tt.asOf),
    tt.at ? knowledgeAt(ctx, {}) : Promise.resolve(null),
    openConflictCounts(ctx),
  ]);

  const deleted = sp.deleted === "1" ? <p className="evx-notice" role="status">{E.deleted}</p> : null;

  if (!span.first) {
    return (
      <>
        {deleted}
        <EmptyState
          title={E.feed.empty}
          text={E.feed.emptyText}
          action={
            <LinkButton href={`/${locale}/memories/new`} variant="solid">
              {E.newMemory}
            </LinkButton>
          }
        />
      </>
    );
  }

  const today = todayUTC();
  const ttq = timeTravelQuery(tt);
  const memHref = (id: string) => `/${locale}/memories/${id}${ttq}`;
  const nowById = new Map((now ?? []).map((k) => [k.memory_id, k]));
  const items = [...snapshot].sort((a, b) => a.title.localeCompare(b.title, locale));

  function relation(k: KnowledgeAtRow) {
    if (!now) return null;
    const cur = nowById.get(k.memory_id);
    if (!cur) return <EvidenceMark kind="outdated">{E.snapshot.goneSince}</EvidenceMark>;
    if (cur.version_id === k.version_id) return <span className="muted">{E.snapshot.sameNow}</span>;
    return (
      <Link className="mem-link" href={`/${locale}/memories/${k.memory_id}?a=${k.version_no}&b=${cur.version_no}#diff`}>
        <EvidenceMark kind="outdated">{fill(E.snapshot.changedSince, { n: cur.version_no })}</EvidenceMark>
      </Link>
    );
  }

  const days: JourneyDay[] = groupByDay(feed).map((g) => ({
    day: g.day,
    sheets: g.items.map((f) => ({
      versionId: f.version_id,
      memoryId: f.memory_id,
      title: cleanTitle(f.title, locale) || (f.redacted_at ? E.feed.redacted : E.feed.untitled),
      change: f.change_type,
      versionNo: f.version_no,
      kind: f.kind,
    })),
  }));

  const feedBase = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    if (tt.at) {
      p.set("mode", tt.mode);
      p.set("at", tt.at);
    }
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    const s = p.toString();
    return `/${locale}/evolution/record${s ? `?${s}` : ""}`;
  };

  return (
    <>
      {deleted}
      {counts.total > 0 && (
        <p className="evx-notice evx-conf-counts">
          {(["contradiction", "tension", "overlap"] as const)
            .filter((g) => counts[g] > 0)
            .map((g) =>
              g === "overlap" ? (
                <span key={g} className="label">
                  {E.conflicts.groups[g]} <bdi className="latin">{fmtNumber(counts[g], locale)}</bdi>
                </span>
              ) : (
                <EvidenceMark key={g} kind={g === "contradiction" ? "conflict" : "uncertain"}>
                  {E.conflicts.groups[g]} {fmtNumber(counts[g], locale)}
                </EvidenceMark>
              ),
            )}{" "}
          <Link className="mem-link" href={`/${locale}/evolution/conflicts`}>
            {E.views.conflicts}
          </Link>
        </p>
      )}

      {/* The record opens on what changed; choosing a moment or one kind of change is one press away. */}
      <details className="fold evx-controls" open={Boolean(tt.at || fq.type)}>
        <summary>{E.time.controls}</summary>
      <TimeTravelControl
        locale={locale}
        mode={tt.mode}
        at={tt.at}
        min={span.first.slice(0, 10)}
        max={today}
        marks={span.changeDays}
        labels={E.time}
      />
      <nav aria-label={E.feed.filter} className="evx-filter">
        {([undefined, "create", "update", "correct", "retract", "merge"] as const).map((type) => (
          <Link
            key={type ?? "all"}
            href={feedBase({ type })}
            className="evx-chip"
            aria-current={fq.type === type ? "page" : undefined}
            scroll={false}
          >
            {type ? E.change[type] : E.feed.all}
          </Link>
        ))}
      </nav>
        <AxesNote E={E} />
      </details>

      <section className="evx-journey" aria-labelledby="evx-journey">
        <header className="evx-head">
          <h2 id="evx-journey" className="label">
            {tt.at && tt.mode === "recorded" ? fill(E.feed.labelAt, { date: fmtDay(tt.at, locale) }) : E.journey.label}
          </h2>
        </header>
        {feed.length === 0 ? (
          <p className="muted">{fq.type || fq.before ? E.feed.emptyFiltered : E.feed.empty}</p>
        ) : (
          <Journey
            key={`${fq.type ?? ""}|${fq.before ?? ""}|${tt.mode}|${tt.at ?? ""}`}
            days={days}
            locale={locale}
            labels={{ ...E.journey, change: E.change, kind: E.kind, fromTo: E.period.fromTo, origin: E.origin }}
          />
        )}
        {feed.length === FEED_PAGE && (
          <Link className="btn btn-line" href={feedBase({ type: fq.type, before: feed[feed.length - 1].sys_from })} scroll={false}>
            {E.feed.older}
          </Link>
        )}
      </section>

      <details className="fold evx-snapshot-fold">
        <summary>
          {tt.at ? `${E.snapshot.label} · ${fmtDay(tt.at, locale)}` : E.snapshot.labelNow} · {fill(E.journey.snapshot, { n: fmtNumber(items.length, locale) })}
        </summary>
        <section className="evx-snapshot paper" aria-label={tt.at ? E.snapshot.label : E.snapshot.labelNow}>
          {items.length === 0 ? (
            <EmptyState title={E.snapshot.empty} text={E.snapshot.emptyText} />
          ) : (
            <ul className="evx-snap-list">
              {items.slice(0, SNAPSHOT_MAX).map((k) => (
                <li key={k.version_id} className="evx-snap-item">
                  <div className="evx-snap-top">
                    <Link href={memHref(k.memory_id)} className="evx-snap-title" dir="auto">
                      {cleanTitle(k.title, locale)}
                    </Link>
                  </div>
                  <p className="evx-snap-body" dir="auto">
                    {brief(k.content, { lang: locale, title: k.title, max: 160 }).text}
                  </p>
                  <p className="evx-meta">
                    <span className="label">{E.kind[k.kind]}</span>
                    <Period from={k.valid_from} to={k.valid_to} locale={locale} E={E} />
                    {relation(k)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {items.length > SNAPSHOT_MAX && <p className="muted">{fill(E.compare.more, { n: fmtNumber(items.length - SNAPSHOT_MAX, locale) })}</p>}
        </section>
      </details>
    </>
  );
}
