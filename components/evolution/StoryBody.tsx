import Link from "next/link";
import { EmptyState, EvidenceMark } from "@/components/ui/State";
import { context } from "@/lib/memory/service";
import { loadEvolution } from "@/lib/evolution/service";
import { setChangeLabelAction, setMemoryDomainAction } from "@/lib/evolution/actions";
import {
  buildChapters, buildEvents, buildInsights, buildRecord, comparePeriods, isEvolution, summarize, visibleAt,
  type CompareMode, type EvoEvent, type EvoInput, type RecordItem,
} from "@/lib/evolution/model";
import { DOMAINS } from "@/lib/evolution/facets";
import { composeNarrative } from "@/lib/evolution/narrative";
import type { ChangeLabel } from "@/lib/supabase/types";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { digest, strongest, type Heading, type Shift } from "@/lib/evolution/digest";
import { brief, cleanTitle } from "@/lib/text/brief";
import { pluralForm } from "@/lib/i18n/config";
import { arrow, fill, fmtDay, fmtMonth, fmtNumber } from "./format";

type Search = Record<string, string | string[] | undefined>;
type S = Dictionary["evolution"]["story"];
type L = Dictionary["evolution"]["labels"];
type D = Dictionary["evolution"]["domains"];

const RECORD_SHOWN = 12;
const EVENT_LABELS: ChangeLabel[] = ["world_change", "status_change", "elaboration", "rewording", "restatement", "correction"];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** The title the memory had at the event (an end shows what ended), never a later title. */
const titleAt = (e: EvoEvent, fallback: (id: string) => string) => (e.phase === "ended" ? e.before : e.after)?.title || fallback(e.memoryId);
const yearOf = (t: string) => new Date(t).getUTCFullYear();

/** Latest visible title of every memory, and the number/record time of every version. */
function lookups(input: EvoInput) {
  const title = new Map<string, { t: string; at: number }>();
  const version = new Map<string, { no: number; sysFrom: string; memoryId: string }>();
  for (const v of input.versions) {
    version.set(v.id, { no: v.versionNo, sysFrom: v.sysFrom, memoryId: v.memoryId });
    if (!visibleAt(v, input.now) || !v.title) continue;
    const cur = title.get(v.memoryId);
    if (!cur || Date.parse(v.validFrom) > cur.at) title.set(v.memoryId, { t: v.title, at: Date.parse(v.validFrom) });
  }
  return { rawTitle: (id: string) => title.get(id)?.t ?? "—", version };
}

/** «تحوّلاتي»: the story of the owner's change, read from their own record. */
export async function StoryBody({ searchParams, locale, t }: { searchParams: Promise<Search>; locale: Locale; t: Dictionary }) {
  const E = t.evolution;
  const St = E.story;
  const sp = await searchParams;
  const input = await loadEvolution(await context());
  const { rawTitle, version } = lookups(input);
  const titleOf = (id: string) => cleanTitle(rawTitle(id), locale);
  const events = buildEvents(input);
  const evo = events.filter(isEvolution);

  if (evo.length < 2) {
    return (
      <EmptyState title={St.emptyTitle} text={St.emptyText} action={<Link href={`/${locale}/evolution/record`} className="btn btn-line">{St.toRecord}</Link>} />
    );
  }

  const chapters = buildChapters(input, events);
  const shift = chapters[0]?.prologue ? 0 : 1; // the prologue is unnumbered; chapter 1 follows it
  const no = (c: { index: number }) => String(c.index + shift).padStart(2, "0");
  const chName = (c: { index: number; prologue: boolean }) => (c.prologue ? St.prologue : fill(St.chapter, { n: n(c.index + shift) }));
  const insights = buildInsights(input, events, chapters);
  const record = buildRecord(input);
  const corrections = record.filter((r) => r.label === "correction" || r.label === "rewording" || r.label === "restatement" || r.label === "retraction");
  const summary = summarize(events, insights, record);

  // Period comparison: whole years, from the first year with evolution to this year.
  const first = yearOf(summary.start ?? input.now);
  const last = yearOf(input.now);
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const pick = (v: string | undefined, d: number) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= first && n <= last ? n : d;
  };
  const ya = pick(one(sp.a), first);
  const yb = pick(one(sp.b), last);
  const mode: CompareMode = one(sp.mode) === "then" ? "then" : "now";
  const range = (y: number) => ({ start: `${y}-01-01T00:00:00.000Z`, end: `${y + 1}-01-01T00:00:00.000Z` });
  const cmp = ya !== yb ? comparePeriods(input, range(ya), range(yb), mode) : null;
  const compared = one(sp.a) !== undefined || one(sp.b) !== undefined;
  const stages = digest(chapters, events, locale);
  const top = strongest(stages);
  const month = (iso: string) => fmtMonth(iso, locale);
  const headline = (h: Heading) =>
    h.type === "quiet" ? St.heading.quiet
      : h.type === "move" ? fill(St.heading.move, { from: h.from, to: h.to })
      : h.type === "began" ? h.domains.map((d) => St.heading.began[d]).join(St.narrative.andLast)
      : fill(St.heading[h.type], { domains: h.domains.map((d) => E.domains[d]).join(St.narrative.andLast) });
  // Said once for the whole story, not in every stage.
  const thin = [...new Set(chapters.flatMap((c) => c.unknownDomains))];
  const n = (x: number) => fmtNumber(x, locale);
  const yr = (y: number) => String(y); // a year is a label, never a grouped number
  const list = (xs: string[]) => xs.join(St.narrative.and);

  return (
    <div className="evs">
      <section className="evs-lede enter" aria-labelledby="evs-narr">
        <h2 id="evs-narr" className="label">{St.narrative.label}</h2>
        <p className="evs-narrative" dir="auto">
          {top && `${top.change ? fill(St.short.change, { title: top.title, a: bare(top.change.before), b: bare(top.change.after), date: month(top.at) }) : fill(St.short.event, { title: top.title, date: month(top.at) })} `}
          {fill(St.short.span, { start: month(summary.start ?? input.now), stages: fill(pluralForm(St.short.stages, stages.length, locale), { n: n(stages.length) }), domains: list(summary.domains.map((d) => E.domains[d])) })}
        </p>
      </section>

      <nav className="evs-index" aria-label={St.index}>
        <ol>
          {chapters.map((c) => (
            <li key={c.index}>
              <a href={`#ch-${c.index + 1}`} className="evs-index-link">
                <span className="index latin" aria-hidden="true">{c.prologue ? "·" : no(c)}</span>
                <span className="sr-only">{chName(c)}</span>
                <span className="evs-ticks" aria-hidden="true">
                  {c.events.map((e) => <i key={e.id} data-phase={e.phase} />)}
                </span>
                <span className="evs-index-range">{fmtMonth(c.start, locale)}</span>
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <ol className="evs-chapters">
        {stages.map(({ chapter: c, heading, shifts }) => (
          <li key={c.index} id={`ch-${c.index + 1}`} className="evs-chapter enter" aria-labelledby={`ch-${c.index + 1}-h`}>
            <header className="evs-ch-head">
              <span className="evs-ch-no index latin" aria-hidden="true">{c.prologue ? "—" : no(c)}</span>
              <p className="label">{fill(St.chapterRange, { from: month(c.start), to: month(c.end) })}</p>
              <h3 id={`ch-${c.index + 1}-h`} className="display display-sm" dir="auto">{headline(heading)}</h3>
            </header>
            <div className="evs-stage">
              {shifts.length > 0 ? (
                <ol className="evs-events">
                  {shifts.map((x) => <ShiftLine key={x.key} x={x} St={St} locale={locale} />)}
                </ol>
              ) : (
                <p className="evs-text">{St.quietText}</p>
              )}
              <details className="fold evs-all">
                <summary>{St.all} <span className="latin">{n(c.events.length)}</span></summary>
                <ol className="evs-events">
                  {c.events.map((e) => (
                    <EventLine key={e.id} e={e} St={St} Lb={E.labels} Dm={E.domains} locale={locale} title={cleanTitle(titleAt(e, rawTitle), locale)} version={version} />
                  ))}
                </ol>
              </details>
            </div>
          </li>
        ))}
      </ol>

      <div className="evs-more">
      <details className="fold evs-section">
        <summary>{St.trends.title}</summary>
        <p className="evs-text">
          {composeNarrative(summary, St.narrative, { month, number: n, title: titleOf, domain: (d) => E.domains[d] }).join(" ")}
        </p>
        <ul className="evs-trends">
          {insights.flatMap((i) =>
            i.type === "domain_trend"
              ? [<li key={i.domain}>{E.domains[i.domain]}: {list((["began", "changed", "ended", "stable"] as const).filter((k) => i[k] > 0).map((k) => fill(St.trends[k], { n: n(i[k]) })))}</li>]
              : [],
          )}
        </ul>
        {thin.length > 0 && <p className="evs-unknown">{fill(St.unknown, { domains: list(thin.map((d) => E.domains[d])) })}</p>}
        <h3 className="label">{St.insights.title}</h3>
        <ul className="evs-insights">
          {insights.flatMap((i, k) => {
            let text: string | null = null;
            if (i.type === "persistent_goal") text = fill(St.insights.persistent_goal, { title: titleOf(i.memoryId), date: fmtMonth(i.since, locale) });
            if (i.type === "changed_goal") text = fill(St.insights.changed_goal, { title: titleOf(i.memoryId), date: fmtMonth(i.at, locale) });
            if (i.type === "skill_across_projects") text = fill(St.insights.skill_across_projects, { title: titleOf(i.skillId), projects: list(i.projectIds.map(titleOf)) });
            if (i.type === "transition_period") text = fill(St.insights.transition_period, { n: n(i.chapter + 1), count: n(i.count) });
            if (!text) return [];
            const basis = [...new Set(i.basis.flatMap((b) => version.get(b)?.memoryId ?? []))].slice(0, 4);
            return [
              <li key={k}>
                <EvidenceMark kind="inference">{St.insights.type}</EvidenceMark> <span dir="auto">{text}</span>
                <span className="evs-basis-list">
                  {St.insights.basis}:{" "}
                  {basis.map((id) => <Link key={id} href={`/${locale}/memories/${id}`} dir="auto">{titleOf(id)}</Link>)}
                </span>
              </li>,
            ];
          })}
        </ul>
      </details>

      <details className="fold evs-section" id="evs-compare" open={compared}>
        <summary>{St.compare.title}</summary>
        <form className="evs-compare-form" method="get" action={`/${locale}/evolution#evs-compare`}>
          <label>
            <span className="label">{St.compare.a}</span>
            <select name="a" defaultValue={ya} className="field-control">
              {years.map((y) => <option key={y} value={y}>{yr(y)}</option>)}
            </select>
          </label>
          <label>
            <span className="label">{St.compare.b}</span>
            <select name="b" defaultValue={yb} className="field-control">
              {years.map((y) => <option key={y} value={y}>{yr(y)}</option>)}
            </select>
          </label>
          <fieldset className="evs-mode">
            <legend className="label">{St.compare.mode}</legend>
            {(["now", "then"] as const).map((m) => (
              <label key={m}>
                <input type="radio" name="mode" value={m} defaultChecked={mode === m} /> {St.compare[m]}
              </label>
            ))}
          </fieldset>
          <button type="submit" className="btn btn-line">{St.compare.go}</button>
        </form>
        {cmp && cmp.insufficient ? (
          <p className="evs-unknown">
            <EvidenceMark kind="missing">{fill(St.compare.insufficient, { which: cmp.insufficient === "b" ? yr(yb) : yr(ya) })}</EvidenceMark>
          </p>
        ) : cmp ? (
          <div className="evs-cmp">
            {cmp.domains.map((d) => (
              <section key={d.domain} className="evs-cmp-domain" aria-label={E.domains[d.domain]}>
                <h3 className="label">{E.domains[d.domain]}</h3>
                {(d.unknownInA || d.unknownInB) && (
                  <p className="evs-cmp-unknown">
                    <EvidenceMark kind="missing">{fill(St.compare.unknownIn, { which: yr(d.unknownInA ? ya : yb) })}</EvidenceMark>
                  </p>
                )}
                <ul>
                  {d.items.map((i) => (
                    <li key={i.memoryId} data-status={i.status}>
                      <span className="evs-status">{St.compare.status[i.status]}</span>{" "}
                      <Link href={`/${locale}/memories/${i.memoryId}`} dir="auto">{titleOf(i.memoryId)}</Link>
                      {i.state && <span className="evs-state"> · {St.compare.state[i.state as keyof typeof St.compare.state] ?? i.state}</span>}
                      {i.status === "changed" && i.a && i.b && (
                        <span className="evs-cmp-ba" dir="auto">
                          {brief(i.a.content, { lang: locale, max: 90 }).text} <span aria-hidden="true">{arrow(locale)}</span> {brief(i.b.content, { lang: locale, max: 90 }).text}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : null}
      </details>

      <details className="fold evs-section">
        <summary>{St.record.title}</summary>
        <p className="evs-text">{St.record.lede}</p>
        {corrections.length === 0 ? (
          <p>{St.record.empty}</p>
        ) : (
          <ul className="evs-record">
            {corrections.slice(0, RECORD_SHOWN).map((r) => (
              <RecordLine key={r.versionId} r={r} St={St} Lb={E.labels} locale={locale} />
            ))}
          </ul>
        )}
        <Link href={`/${locale}/evolution/record`} className="mem-link">{St.record.more}</Link>
      </details>
      </div>
    </div>
  );
}

const bare = (t: string) => t.replace(/[.،؛\s]+$/u, "");

/** One shift: what it is, when, and for a real change what was and what became. Its evidence is in the stage's list. */
function ShiftLine({ x, St, locale }: { x: Shift; St: S; locale: Locale }) {
  return (
    <li className="evs-event" data-phase={x.change ? "changed" : x.lead.phase}>
      <p className="evs-meta label">
        {(x.change ? [St.phase.changed] : x.phases.map((p) => St.phase[p])).join(St.narrative.and)} · {fmtMonth(x.at, locale)}
      </p>
      <h4 className="evs-title">
        <Link href={`/${locale}/memories/${x.lead.memoryId}`} dir="auto">{x.title}</Link>
      </h4>
      {x.change ? (
        <div className="evs-ba paper">
          <p dir="auto"><span className="label">{St.was}</span> {x.change.before}</p>
          <p dir="auto"><span className="label">{St.became}</span> {x.change.after}</p>
        </div>
      ) : (
        x.text && <p className="evs-text" dir="auto">{x.text}</p>
      )}
    </li>
  );
}

function EventLine({ e, St, Lb, Dm, locale, title, version }: {
  e: EvoEvent; St: S; Lb: L; Dm: D; locale: Locale; title: string; version: Map<string, { no: number; sysFrom: string }>;
}) {
  const v = version.get(e.versionId);
  const knownLate = v && Date.parse(v.sysFrom) - Date.parse(e.at) > 30 * 86_400_000;
  const possible = e.phase === "changed" && e.ambiguous;
  const said = (x: EvoEvent["before"]) => brief(x?.content, { lang: locale, max: 220 }).text;
  const text = brief((e.phase === "ended" ? e.before : e.after)?.content, { lang: locale, title, max: 220 }).text;
  return (
    <li className="evs-event" data-phase={e.phase} data-unsettled={possible || e.conflicted ? "1" : undefined}>
      <p className="evs-meta label">
        <span>{Dm[e.domain]}</span> · <span>{possible ? St.possible : e.phase === "changed" && e.label ? Lb[e.label] : St.phase[e.phase]}</span> · <span>{fmtDay(e.at, locale)}</span>
      </p>
      <h4 className="evs-title">
        <Link href={`/${locale}/memories/${e.memoryId}`} dir="auto">{title}</Link>
      </h4>
      {e.phase === "changed" && e.before && e.after ? (
        <div className="evs-ba paper">
          <p dir="auto"><span className="label">{St.before}</span> {said(e.before)}</p>
          <p dir="auto"><span className="label">{St.after}</span> {said(e.after)}</p>
        </div>
      ) : (
        text && <p className="evs-text" dir="auto">{text}</p>
      )}
      <div className="evs-notes">
        {v && (
          <Link href={`/${locale}/memories/${e.memoryId}`} className="evs-evidence">
            <EvidenceMark kind="fact">{fill(St.evidence, { n: v.no })}</EvidenceMark>
          </Link>
        )}
        {knownLate && <span>{fill(St.knownLater, { date: fmtDay(v.sysFrom, locale) })}</span>}
        {e.correctedInRecord && <span>{St.correctedLater}</span>}
        {possible && <EvidenceMark kind="uncertain">{St.possibleHint}</EvidenceMark>}
        {e.conflicted && (
          <Link href={`/${locale}/evolution/conflicts`} className="evs-evidence">
            <EvidenceMark kind="conflict">{St.conflicted}</EvidenceMark>
          </Link>
        )}
        {e.labelMethod && e.phase === "changed" && !possible && <span className="evs-method">{St.method[e.labelMethod]}</span>}
      <details className="evs-fix">
        <summary>{St.fix}</summary>
        {e.phase === "changed" && (
          <form action={setChangeLabelAction} className="evs-fix-form">
            <input type="hidden" name="id" value={e.versionId} />
            <label>
              <span className="label">{St.fixLabel}</span>
              <select name="label" defaultValue={possible ? "" : e.label ?? undefined} className="field-control" required>
                {possible && <option value="" disabled>{St.choose}</option>}
                {EVENT_LABELS.map((l) => <option key={l} value={l}>{Lb[l]}</option>)}
              </select>
            </label>
            <button type="submit" className="btn btn-line">{St.save}</button>
          </form>
        )}
        <form action={setMemoryDomainAction} className="evs-fix-form">
          <input type="hidden" name="id" value={e.memoryId} />
          <label>
            <span className="label">{St.fixDomain}</span>
            <select name="domain" defaultValue={e.domain} className="field-control">
              {DOMAINS.map((d) => (
                <option key={d} value={d}>{Dm[d]}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-line">{St.save}</button>
        </form>
      </details>
      </div>
    </li>
  );
}

function RecordLine({ r, St, Lb, locale }: { r: RecordItem; St: S; Lb: L; locale: Locale }) {
  return (
    <li className="evs-rec">
      <p className="evs-meta label">
        <span>{Lb[r.label]}</span> · <span>{fmtDay(r.recordedAt, locale)}</span> · <span>{St.method[r.method]}</span>
      </p>
      <Link href={`/${locale}/memories/${r.memoryId}`} dir="auto">{cleanTitle(r.title, locale) || "—"}</Link>
      {r.label !== "retraction" && (
        <details className="evs-fix">
          <summary>{St.fix}</summary>
          <form action={setChangeLabelAction} className="evs-fix-form">
            <input type="hidden" name="id" value={r.versionId} />
            <label>
              <span className="label">{St.fixLabel}</span>
              <select name="label" defaultValue={r.label} className="field-control">
                {EVENT_LABELS.map((l) => <option key={l} value={l}>{Lb[l]}</option>)}
              </select>
            </label>
            <button type="submit" className="btn btn-line">{St.save}</button>
          </form>
        </details>
      )}
    </li>
  );
}
