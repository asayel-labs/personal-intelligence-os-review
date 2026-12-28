import type { ReactNode } from "react";
import Link from "next/link";
import { z } from "zod";
import { BatchReview, type BatchContext } from "@/components/inbox/BatchReview";
import { fmt, fmtDay, labelOf } from "@/components/inbox/format";
import { ClaimList, type ClaimLabels } from "@/components/evidence/ClaimList";
import { ErrorState, SectionHead } from "@/components/ui/State";
import { Icon } from "@/components/ui/Icon";
import { ConflictLabel } from "@/components/evolution/parts";
import { context } from "@/lib/memory/service";
import { llmConfigured } from "@/lib/ai/llm";
import { getBatch } from "@/lib/ingest/queries";
import { listRuns, loadRun, type RunView } from "@/lib/dream/queries";
import { DREAM_STEPS, MAX_CALLS, progress, type DreamStep, type StepStat } from "@/lib/dream/plan";
import { dateLocale, dirOf, type Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { DreamRunner } from "./DreamRunner";
import { DreamScene } from "./DreamScene";
import type { SceneRun } from "@/lib/dream/scene";
import { StartDreamButton } from "./StartDreamButton";

const uuid = z.string().uuid();
type D = Dictionary["dream"];

/**
 * A run is driven step by step by the page that started it (DreamRunner). If that page is closed the
 * run stays "running" in the database although nothing advances it; past the longest possible run
 * (six steps × the action's 300 s limit) it is shown as paused, with "continue" — never re-started.
 */
const STALL_MS = 30 * 60_000;
const EMPTY_SCENE: SceneRun = { merges: [], links: [], conflicts: [], stale: [], gaps: { goals: [], projects: [], people: [] } };
const shownStatus = (r: { status: RunView["status"]; createdAt: string }) =>
  r.status === "running" && Date.now() - Date.parse(r.createdAt) > STALL_MS ? ("paused" as const) : r.status;

/**
 * Per-user Dream content. Reads the session and the URL, so it renders at request time inside the
 * page's <Suspense> boundary. `?run=<id>` shows one run (and drives it when `go=1`);
 * `?batch=<id>` reviews a Dream batch on one screen; otherwise: start + earlier runs.
 */
export async function DreamContent({ locale, t, searchParams }: { locale: Locale; t: Dictionary; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const d = t.dream;
  const ctx = await context();
  const sp = await searchParams;
  const ai = llmConfigured(ctx.user.id);

  const batchId = uuid.safeParse(sp.batch);
  if (batchId.success) {
    const batch = await getBatch(ctx, batchId.data);
    if (!batch || batch.origin !== "dream") {
      return <ErrorState title={d.review.notFound} action={<BackLink href={`/${locale}/dream`} label={d.back} />} />;
    }
    const { data: run } = await ctx.db.from("dream_runs").select("id").contains("stats", { batch_id: batch.id }).maybeSingle();
    const review: BatchContext = {
      heading: fmt(d.review.heading, { date: fmtDay(batch.createdAt, locale) }, locale),
      meta: d.review.meta,
      notes: d.review.notes,
      back: { href: run ? `/${locale}/dream?run=${run.id}` : `/${locale}/dream`, label: run ? d.review.back : d.back },
      merge: d.merge,
      serendipity: d.serendipity,
    };
    return <BatchReview batch={batch} locale={locale} labels={t.inbox} context={review} />;
  }

  const runId = uuid.safeParse(sp.run);
  if (runId.success) {
    const run = await loadRun(ctx, runId.data);
    if (!run) return <ErrorState title={d.notFound} action={<BackLink href={`/${locale}/dream`} label={d.back} />} />;
    return <RunDetail run={run} locale={locale} t={t} ai={ai} autoStart={sp.go === "1"} />;
  }

  const runs = await listRuns(ctx);
  // The entry is the latest dream's own weave (real threads only); with no dream yet, the empty orbit.
  const latest = runs[0] ? await loadRun(ctx, runs[0].id) : null;
  return (
    <div className="dr-index">
      <figure className="dr-entry">
        {latest ? (
          <Link href={`/${locale}/dream?run=${latest.id}`} className="dr-entry-link" aria-label={`${d.recent.latest} · ${fmtDateTime(latest.createdAt, locale)}`}>
            <DreamScene run={latest} rtl={dirOf(locale) === "rtl"} labels={d.scene} />
          </Link>
        ) : (
          <DreamScene run={EMPTY_SCENE} rtl={dirOf(locale) === "rtl"} labels={{ ...d.scene, empty: d.recent.empty }} />
        )}
        {latest && (
          <figcaption className="dr-entry-cap label">
            {d.recent.latest} · <time dateTime={latest.createdAt}>{fmtDateTime(latest.createdAt, locale)}</time> · {d.status[shownStatus(latest)]}
          </figcaption>
        )}
      </figure>
      <div className="dr-start">
        <StartDreamButton locale={locale} describedBy="dr-writes" labels={{ start: d.start, starting: d.starting, errors: d.errors }} />
        <p id="dr-writes" className="field-hint">
          {d.writes}
        </p>
        {!ai && (
          <p className="dr-notice" role="note">
            {d.aiOff}
          </p>
        )}
      </div>

      {runs.length > 0 && (
      <section aria-labelledby="dr-recent" className="dr-recent">
        <SectionHead id="dr-recent" label={d.recent.label} />
        {(
          <ul className="dr-runs">
            {runs.map((r) => (
              <li key={r.id}>
                <Link href={`/${locale}/dream?run=${r.id}`} className="dr-run-link">
                  <span className="dr-run-date">
                    <time dateTime={r.createdAt} suppressHydrationWarning>
                      {fmtDateTime(r.createdAt, locale)}
                    </time>
                  </span>
                  <span className="label" data-status={shownStatus(r)}>
                    {d.status[shownStatus(r)]}
                  </span>
                  <span className="dr-run-counts">{fmt(d.recent.counts, { p: r.proposals, c: r.conflicts, s: r.stale, g: r.gaps }, locale)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}

      <details className="fold dr-intro">
        <summary>{d.protocol}</summary>
        <ol className="dr-steps">
          {d.steps.map(([name, text], i) => (
            <li key={name}>
              <span className="index latin" aria-hidden="true">
                {String(i + 1).padStart(2, "0")}
              </span>
              <p className="dr-step-name">{name}</p>
              <p className="dr-step-text">{text}</p>
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="btn btn-quiet dr-back">
      <Icon name="arrow" />
      {label}
    </Link>
  );
}

const fmtDateTime = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(iso));

function RunDetail({ run, locale, t, ai, autoStart }: { run: RunView; locale: Locale; t: Dictionary; ai: boolean; autoStart: boolean }) {
  const d = t.dream;
  const running = run.status === "running";
  const steps = progress(run.stats, running);
  const stat = (s: DreamStep) => run.stats.steps[s];
  const claimLabels: ClaimLabels = {
    evidence: t.evidence, citation: t.assistant.citation, openMemory: t.assistant.openMemory, openSource: t.assistant.openSource, cite: t.assistant.cite,
    check: t.assistant.check, support: t.assistant.support, downgraded: t.assistant.downgraded, supportDowngrade: t.assistant.supportDowngrade,
    provenance: t.assistant.provenance,
  };
  const memoryLink = (m: { memoryId: string; title: string | null }) =>
    m.memoryId && m.title ? (
      <Link href={`/${locale}/memories/${m.memoryId}`} className="dr-mem">
        <bdi>{m.title}</bdi>
      </Link>
    ) : (
      <span className="dr-mem dr-gone">—</span>
    );
  const pendingProposals = run.batch?.pending ?? 0;

  return (
    <>
      <header className="dr-run-head">
        <p className="page-eyebrow">
          <BackLink href={`/${locale}/dream`} label={d.back} />
          <span className="label" data-status={shownStatus(run)}>
            {d.status[shownStatus(run)]}
          </span>
        </p>
        <h2 className="display display-sm">
          {fmt(d.runTitle, { date: fmtDateTime(run.createdAt, locale) }, locale)}
        </h2>
        {!ai && running && (
          <p className="dr-notice" role="note">
            {d.aiOff}
          </p>
        )}
        {shownStatus(run) === "paused" && !autoStart && (
          <p className="dr-notice" role="note">
            {fmt(d.paused, { n: Math.max(steps.findIndex((s) => s.state === "active"), 0) + 1 }, locale)}
          </p>
        )}
      </header>

      <DreamRunner
        runId={run.id}
        locale={locale}
        autoStart={autoStart}
        running={running}
        steps={steps.map((s, i) => ({ name: d.steps[i][0], state: s.state }))}
        calls={run.stats.calls}
        maxCalls={MAX_CALLS}
        tokens={run.tokensUsed}
        labels={{ progress: d.progress, runner: d.runner, budget: d.budget }}
        scene={<DreamScene run={run} rtl={dirOf(locale) === "rtl"} labels={d.scene} />}
      />

      <section className="dr-summary" aria-labelledby="dr-summary">
        <h2 id="dr-summary" className="label">
          {d.summary.label}
        </h2>
        <dl>
          {(
            [
              ["links", run.links.length],
              ["conflicts", run.conflicts.length],
              ["inferences", run.digest && !run.digest.redacted ? run.digest.claims.length : 0],
              ["gaps", run.gaps.goals.length + run.gaps.projects.length + run.gaps.people.length],
              ["merges", run.merges.length],
              ["stale", run.stale.length],
            ] as const
          ).map(([k, n]) => (
            <div key={k} data-zero={n === 0 ? "1" : undefined}>
              <dt>{d.summary[k]}</dt>
              <dd className="latin">{n}</dd>
            </div>
          ))}
        </dl>
      </section>

      {run.batch && (
        <div className="dr-review-cta">
          {pendingProposals > 0 ? (
            <Link href={`/${locale}/dream?batch=${run.batch.id}`} className="btn btn-solid">
              <Icon name="check" />
              {fmt(d.reviewCta, { n: pendingProposals }, locale)}
            </Link>
          ) : (
            <p>
              {d.reviewDone}{" "}
              <Link href={`/${locale}/dream?batch=${run.batch.id}`} className="dr-inline-link">
                {d.recent.open}
              </Link>
            </p>
          )}
        </div>
      )}

      <div className="dr-findings">
        <Finding step="duplicates" index={1} d={d} stat={stat("duplicates")} locale={locale} empty={run.merges.length === 0}>
          <ul className="dr-list">
            {run.merges.map((m) => (
              <li key={m.id} data-status={m.redacted ? "redacted" : m.status}>
                <p className="dr-pair">
                  {memoryLink(m.keep)} <span className="dr-rel label">{d.merge.label}</span> {memoryLink(m.merge)}
                </p>
                {!m.redacted && <p className="dr-reason" dir="auto">{m.reason}</p>}
                <p className="dr-item-status label">{m.redacted ? d.proposalStatus.redacted : d.proposalStatus[m.status]}</p>
              </li>
            ))}
          </ul>
        </Finding>

        <Finding step="relationships" index={2} d={d} stat={stat("relationships")} locale={locale} empty={run.links.length === 0}>
          <ul className="dr-list">
            {run.links.map((l) => (
              <li key={l.id} data-status={l.redacted ? "redacted" : l.status} data-origin={l.origin}>
                <p className="dr-pair">
                  {memoryLink(l.from)} <span className="dr-rel label">{labelOf(t.inbox.relations, l.relation)}</span> {memoryLink(l.to)}
                </p>
                {!l.redacted && <p className="dr-reason" dir="auto">{l.reason}</p>}
                <p className="dr-item-status label">
                  <span className="dr-origin">{l.origin === "serendipity" ? d.serendipity : d.coCited}</span>
                  {" · "}
                  {l.redacted ? d.proposalStatus.redacted : d.proposalStatus[l.status]}
                </p>
              </li>
            ))}
          </ul>
        </Finding>

        <Finding step="conflicts" index={3} d={d} stat={stat("conflicts")} locale={locale} empty={run.conflicts.length === 0}>
          <ul className="dr-list">
            {run.conflicts.map((c) => (
              <li key={c.id}>
                <p className="dr-pair">
                  <ConflictLabel relation={c.relation} kind={c.kind} closed={c.status !== "open"} E={t.evolution} />{" "}
                  {memoryLink(c.a)} <span aria-hidden="true">⟷</span> {memoryLink(c.b)}
                </p>
                {c.explanation && <p className="dr-reason">{c.explanation}</p>}
              </li>
            ))}
          </ul>
          <Link href={`/${locale}/evolution/conflicts`} className="btn btn-quiet">
            {d.openConflicts}
            <Icon name="arrow" flip />
          </Link>
        </Finding>

        <Finding step="decisions" index={4} d={d} stat={stat("decisions")} locale={locale} empty={run.stale.length === 0}>
          <ul className="dr-list">
            {run.stale.map((s) => (
              <li key={s.memoryId}>
                <p className="dr-pair">{memoryLink(s)}</p>
                {s.since && <p className="dr-item-status label">{fmt(d.since, { date: fmtDay(s.since, locale) }, locale)}</p>}
              </li>
            ))}
          </ul>
        </Finding>

        <Finding
          step="gaps"
          index={5}
          d={d}
          stat={stat("gaps")}
          locale={locale}
          empty={run.gaps.goals.length + run.gaps.projects.length + run.gaps.people.length === 0}
        >
          {(["goals", "projects", "people"] as const).map((k) =>
            run.gaps[k].length ? (
              <div key={k} className="dr-gap">
                <h3 className="label">{d.gaps[k]}</h3>
                <ul className="dr-list dr-list-inline">
                  {run.gaps[k].map((m) => (
                    <li key={m.memoryId}>{memoryLink(m)}</li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          <Link href={`/${locale}/questions`} className="btn btn-quiet">
            {t.gaps.dream}
            <Icon name="arrow" flip />
          </Link>
        </Finding>

        <Finding step="discoveries" index={6} d={d} stat={stat("discoveries")} locale={locale} empty={!run.digest} paper open={Boolean(run.digest)}>
          {run.digest?.redacted ? (
            <p className="dr-reason">{d.digest.redacted}</p>
          ) : run.digest ? (
            <>
              <ClaimList claims={run.digest.claims} sources={run.digest.sources} locale={locale} labels={{ ...claimLabels, evidence: { ...claimLabels.evidence, uncertain: d.digest.possibility } }} />
              <p className="field-hint">{run.digest.claims.some((c) => c.support && c.support !== "unchecked") ? d.digest.noteChecked : d.digest.note}</p>
            </>
          ) : null}
        </Finding>
      </div>
    </>
  );
}

/** One step's findings: its brass index, its outcome in words, then its items (or an honest empty line). */
function Finding({
  step, index, d, stat, locale, empty, paper, open, children,
}: {
  step: DreamStep; index: number; d: D; stat: StepStat | undefined; locale: Locale; empty: boolean; paper?: boolean; open?: boolean; children: ReactNode;
}) {
  const i = DREAM_STEPS.indexOf(step);
  const counts: string[] = [];
  if (stat?.candidates) counts.push(fmt(d.found.candidates, { n: stat.candidates }, locale));
  if (stat?.proposed) counts.push(fmt(d.found.proposed, { n: stat.proposed }, locale));
  if (step === "conflicts" && stat?.ids?.length) counts.push(fmt(d.found.checked, { n: stat.ids.length }, locale));
  if (step === "conflicts" && stat?.conflict_ids?.length) counts.push(fmt(d.found.flagged, { n: stat.conflict_ids.length }, locale));
  // Folded: the summary above carries the counts; each step's items are one tap away.
  return (
    <details className={paper ? "fold dr-finding paper" : "fold dr-finding"} data-state={stat?.status ?? "pending"} open={open}>
      <summary id={`dr-f-${step}`}>
        <span className="index latin" aria-hidden="true">
          {String(index).padStart(2, "0")}
        </span>
        {d.steps[i][0]}
        {counts.length > 0 && <span className="dr-counts">{counts.join(" · ")}</span>}
      </summary>
      {stat?.reason && <p className="dr-note" data-tone={stat.status === "failed" ? "error" : undefined}>{d.reasons[stat.reason]}</p>}
      {!stat ? <p className="dr-muted">{d.empty.waiting}</p> : empty ? (stat.status === "done" && !stat.reason ? <p className="dr-muted">{d.empty[step]}</p> : null) : children}
    </details>
  );
}
