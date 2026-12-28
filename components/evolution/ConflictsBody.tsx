import Link from "next/link";
import { EmptyState, EvidenceMark, SectionHead } from "@/components/ui/State";
import { context, listConflicts, type ConflictView, type VersionLite } from "@/lib/memory/service";
import { detectionOnWriteAvailable } from "@/lib/memory/conflicts";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { cleanTitle } from "@/lib/text/brief";
import { ConflictLabel, Period } from "./parts";
import { conflictGroup, isPracticalKind, type ConflictGroup } from "@/lib/memory/conflict-judge";
import { fill, fmtDay, fmtNumber } from "./format";
import { ResolveConflictForm } from "./ResolveConflictForm";

/**
 * Open conflicts in three groups: real contradictions, possible tensions, overlaps. Each item
 * reads as one line — first versus second, and why — with both statements and the decision one fold
 * away; resolved history below. Nothing is hidden or dropped, only grouped.
 */
const GROUPS: ConflictGroup[] = ["contradiction", "tension", "overlap"];

export async function ConflictsBody({ locale, t }: { locale: Locale; t: Dictionary }) {
  const E = t.evolution;
  const C = E.conflicts;
  const ctx = await context();
  const all = await listConflicts(ctx, { limit: 200 });
  const open = all.filter((c) => c.status === "open");
  const closed = all.filter((c) => c.status !== "open");

  const nameOf = (v: VersionLite) => cleanTitle(v.title, locale) || E.feed.redacted;

  function side(v: VersionLite | null, label: string) {
    return (
      <div className="conf-side paper">
        <p className="label">{label}</p>
        {!v ? (
          <p className="muted">{C.versionGone}</p>
        ) : (
          <>
            <p className="conf-side-top">
              <Link className="mem-link conf-title" href={`/${locale}/memories/${v.memory_id}`} dir="auto">
                {nameOf(v)}
              </Link>
            </p>
            {v.redacted_at ? <p className="muted">{C.versionRedacted}</p> : <p className="mem-reading" dir="auto">{v.content}</p>}
            <p className="evx-meta">
              <Period from={v.valid_from} to={v.valid_to} locale={locale} E={E} />
              {v.sys_to === null ? (
                <span>{C.stillCurrent}</span>
              ) : (
                <EvidenceMark kind="outdated">{C.superseded}</EvidenceMark>
              )}
            </p>
          </>
        )}
      </div>
    );
  }

  function explanation(c: ConflictView) {
    if (!c.explanation) return <p className="muted">{C.noExplanation}</p>;
    const ai = c.detected_by !== "user";
    return (
      <p className="conf-expl">
        {ai ? <EvidenceMark kind="inference">{C.aiExplanation}</EvidenceMark> : <span className="label">{C.explanation}</span>} {c.explanation}
      </p>
    );
  }

  return (
    <>
      {open.length === 0 ? (
        <section className="mem-section" aria-labelledby="conf-open">
          <SectionHead id="conf-open" label={C.open} />
          <EmptyState title={C.openEmpty} text={C.openEmptyText} />
        </section>
      ) : (
        GROUPS.map((g) => {
          const items = open.filter((c) => conflictGroup(c.relation, c.kind) === g);
          if (!items.length) return null;
          return (
            <section key={g} className="mem-section conf-group" data-group={g} aria-labelledby={`conf-${g}`}>
              <SectionHead id={`conf-${g}`} label={`${C.groups[g]} · ${fmtNumber(items.length, locale)}`} />
              <ol className="conf-list">
                {items.map((c) => (
                  <li key={c.id} className="conf-item">
                    <p className="conf-pair">
                      <bdi className="conf-pair-a">{c.a ? nameOf(c.a) : C.versionGone}</bdi>
                      <span className="conf-vs">{C.versus}</span>
                      <bdi className="conf-pair-b">{c.b ? nameOf(c.b) : C.versionGone}</bdi>
                    </p>
                    <p className="conf-head">
                      <ConflictLabel relation={c.relation} kind={c.kind} E={E} />
                    </p>
                    {explanation(c)}
                    <details className="fold conf-act">
                      <summary>{C.act}</summary>
                      <p className="muted">
                        {C.groupHint[g]} {C.detectedBy[c.detected_by as keyof typeof C.detectedBy] ?? c.detected_by} {fill(C.detectedAt, { date: fmtDay(c.created_at, locale) })}.
                      </p>
                      {c.relation === "contradicts" && c.kind && (
                        <p className="muted conf-kind-note">{isPracticalKind(c.kind) ? `${C.kindHint[c.kind]} ${C.possibleNote}` : C.kindHint[c.kind]}</p>
                      )}
                      <div className="conf-sides">
                        {side(c.a, C.sideA)}
                        {side(c.b, C.sideB)}
                      </div>
                      <ResolveConflictForm conflictId={c.id} E={E} M={t.memory} />
                    </details>
                  </li>
                ))}
              </ol>
            </section>
          );
        })
      )}

      <section className="mem-section" aria-labelledby="conf-history">
        <SectionHead id="conf-history" label={C.history} />
        {closed.length === 0 ? (
          <p className="muted">{C.historyEmpty}</p>
        ) : (
          <ol className="conf-history">
            {closed.map((c) => (
              <li key={c.id}>
                <p className="conf-head">
                  <ConflictLabel relation={c.relation} kind={c.kind} closed E={E} />
                  <span>{fill(C.resolvedOn, { status: C.status[c.status], date: c.resolved_at ? fmtDay(c.resolved_at, locale) : "—" })}</span>
                </p>
                <p>
                  {[c.a, c.b].map((v, i) =>
                    v ? (
                      <span key={v.id}>
                        {i > 0 && " ↔ "}
                        <Link className="mem-link" href={`/${locale}/memories/${v.memory_id}`}>
                          {nameOf(v)}
                        </Link>
                      </span>
                    ) : (
                      <span key={i} className="muted">
                        {i > 0 && " ↔ "}
                        {C.versionGone}
                      </span>
                    ),
                  )}
                </p>
                {c.resolution && (
                  <p>
                    <span className="label">{C.decision}</span> <bdi dir="auto">{c.resolution}</bdi>
                  </p>
                )}
                {/* Settled: both statements stay readable on demand, but nothing here reopens the decision. */}
                <details className="conf-closed-sides">
                  <summary className="btn btn-quiet">{C.showSides}</summary>
                  <div className="conf-sides">
                    {side(c.a, C.sideA)}
                    {side(c.b, C.sideB)}
                  </div>
                </details>
              </li>
            ))}
          </ol>
        )}
      </section>
      <details className="fold">
        <summary>{C.how}</summary>
        <p className="muted">{detectionOnWriteAvailable(ctx.user.id) ? C.detectionOn : C.detectionOff}</p>
      </details>
    </>
  );
}
