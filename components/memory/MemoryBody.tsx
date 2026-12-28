import Link from "next/link";
import type { CSSProperties } from "react";
import { notFound } from "next/navigation";
import { EvidenceMark, SectionHead } from "@/components/ui/State";
import { ChangeTag, ConflictLabel, DiffText, OriginTag, Period, VersionNo } from "@/components/evolution/parts";
import { arrow, fill, fmtDay, fmtInstant, fmtNumber, todayUTC } from "@/components/evolution/format";
import { diffWords } from "@/lib/diff/text";
import { parseTimeTravel } from "@/lib/memory/asof";
import { versionPairSchema } from "@/lib/memory/schemas";
import { context, knowledgeAt, listConflicts, memoryDetail, sourceTitles } from "@/lib/memory/service";
import { closedBy, currentVersions, defaultComparePair, latestTitle, latestVersionNo, visibleAt } from "@/lib/memory/timeline";
import { deleteMemoryAndLeaveAction, redactVersionAction, setAiAccessAction } from "@/lib/memory/actions";
import { shareOneAction } from "@/lib/external/actions";
import type { HistoryRow } from "@/lib/supabase/types";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { pluralForm, type Locale } from "@/lib/i18n/config";
import { ChangeForm } from "./ChangeForm";
import { ConfirmAction } from "./ConfirmAction";
import { FlagConflictForm } from "./FlagConflictForm";

type Search = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

/** One memory: current version(s), full timeline, version diff, changes, conflicts, deletion. */
export async function MemoryBody({
  params,
  searchParams,
  locale,
  t,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Search>;
  locale: Locale;
  t: Dictionary;
}) {
  const E = t.evolution;
  const M = t.memory;
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const ctx = await context();
  const detail = await memoryDetail(ctx, id);
  if (!detail) notFound();
  const { memory, history } = detail;
  const [conflicts, nowKnowledge, sourceTitle] = await Promise.all([
    listConflicts(ctx, { memoryId: id, limit: 50 }),
    knowledgeAt(ctx, {}),
    sourceTitles(ctx, detail.history.flatMap((v) => (v.source_id ? [v.source_id] : []))),
  ]);

  const tt = parseTimeTravel({ mode: sp.mode, at: sp.at });
  const nowIso = new Date().toISOString();
  const seenThen = tt.at ? visibleAt(history, tt.asOf, nowIso) : null;
  const current = currentVersions(history);
  const currentIds = new Set(current.map((v) => v.version_id));
  const latest = current.at(-1) ?? null;
  const closers = closedBy(history);
  const byId = new Map(history.map((v) => [v.version_id, v]));
  const title = latestTitle(history) ?? E.feed.untitled;
  const newestFirst = [...history].sort((a, b) => b.version_no - a.version_no);
  // ?v=<version id>: a citation opened this page on the version it used.
  const cited = typeof sp.v === "string" && UUID.test(sp.v) ? sp.v : null;
  const flagged = typeof sp.flagged === "string" && /^\d{1,2}$/.test(sp.flagged) ? Number(sp.flagged) : 0;

  // Version diff (?a=&b=), default = latest meaningful version vs its predecessor.
  const req = versionPairSchema.parse({ a: sp.a, b: sp.b });
  const pair = defaultComparePair(history, req);
  const byNo = new Map(history.map((v) => [v.version_no, v]));
  const va = pair ? byNo.get(pair.a) : undefined;
  const vb = pair ? byNo.get(pair.b) : undefined;
  const comparable = history.filter((v) => v.content !== null).sort((a, b) => a.version_no - b.version_no);

  const versionLabel = (v: HistoryRow) => `v${v.version_no} · ${E.change[v.change_type]} · ${fmtDay(v.valid_from, locale)}`;
  const otherOptions = nowKnowledge
    .filter((k) => k.memory_id !== id)
    .sort((a, b) => a.title.localeCompare(b.title, locale))
    .slice(0, 200)
    .map((k) => ({ id: k.version_id, label: `${short(k.title, 60)} · v${k.version_no}` }));

  function versionText(v: HistoryRow) {
    if (v.redacted_at) return <p className="mem-v-note">{fill(M.redacted, { n: v.version_no, date: fmtDay(v.redacted_at, locale) })}</p>;
    if (v.change_type === "merge") return <p className="mem-v-note">{E.changeHint.merge}</p>;
    if (v.retracted) {
      return (
        <p className="mem-v-note">
          {M.retracted}{" "}
          <Period from={v.valid_from} to={v.valid_to} locale={locale} E={E} />
        </p>
      );
    }
    if (v.change_type === "carry") {
      const origin = v.supersedes_version_id ? byId.get(v.supersedes_version_id) : undefined;
      return <p className="mem-v-note">{fill(M.carryNote, { n: origin?.version_no ?? "?" })}</p>;
    }
    return (
      <div className="mem-v-text">
        {v.title && v.title !== title && <p className="mem-v-title" dir="auto">{v.title}</p>}
        <p dir="auto">{v.content}</p>
      </div>
    );
  }

  return (
    <article className="mem" aria-labelledby="mem-title">
      <header className="page-head mem-head">
        <p className="page-eyebrow">
          <span className="label">{E.kind[memory.kind]}</span>
          <span className="label">{fill(pluralForm(M.versionsCount, history.length, locale), { n: fmtNumber(history.length, locale) })}</span>
        </p>
        <h1 id="mem-title" className="display display-md" dir="auto">
          {title}
        </h1>
        {/* Per-item AI access; anything but "allowed" is shown (and treated) as private. */}
        <form action={setAiAccessAction} className="mem-ai" data-private={memory.ai_access !== "allowed" || undefined}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="access" value={memory.ai_access === "allowed" ? "private" : "allowed"} />
          <span className="label">{memory.ai_access === "allowed" ? M.ai.allowed : M.ai.private}</span>
          <button type="submit" className="btn btn-quiet">
            {memory.ai_access === "allowed" ? M.ai.makePrivate : M.ai.allow}
          </button>
        </form>
        {/* Sharing with outside tools is a separate permission, and a private item has no such switch. */}
        {memory.ai_access === "allowed" && (
          <form action={shareOneAction} className="mem-ai">
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="share" value={memory.external_access === "shared" ? "0" : "1"} />
            <span className="label">{memory.external_access === "shared" ? M.ai.shared : M.ai.closed}</span>
            <button type="submit" className="btn btn-quiet">{memory.external_access === "shared" ? M.ai.stopSharing : M.ai.share}</button>
          </form>
        )}
        {memory.status === "merged" && memory.merged_into_id && (
          <p className="evx-notice">
            {M.merged}{" "}
            <Link className="mem-link" href={`/${locale}/memories/${memory.merged_into_id}`}>
              {M.openMerged}
            </Link>
          </p>
        )}
        {flagged > 0 && (
          <p className="evx-notice" role="status">
            <EvidenceMark kind="conflict">{fill(M.change.conflicts, { n: fmtNumber(flagged, locale) })}</EvidenceMark>{" "}
            <Link className="mem-link" href={`/${locale}/evolution/conflicts`}>
              {M.change.reviewConflicts}
            </Link>
          </p>
        )}
        {tt.at && (
          <p className="evx-notice">
            {fill(tt.mode === "recorded" ? E.time.readingRecorded : E.time.readingValid, { date: fmtDay(tt.at, locale) })}
            {" — "}
            {seenThen ? fill(M.seenThen, { n: seenThen.version_no }) : M.notSeenThen}
          </p>
        )}
      </header>

      {/* 01 · The versions as a stack of sheets: the current one open on top, older ones folded
          beneath it, each showing first what it is about (valid time), then when it was written
          down (record time), so an import date never reads as the date of the event. */}
      <section className="mem-section" aria-labelledby="mem-timeline">
        <SectionHead id="mem-timeline" index="01" label={M.timeline} />
        <p className="field-hint">{M.timelineHint}</p>
        {current.length === 0 && (
          <p className="evx-notice">
            <strong>{M.noCurrent}</strong> {M.noCurrentText}
          </p>
        )}
        <ol className="mem-stack">
          {newestFirst.map((v, i) => {
            const closer = closers.get(v.version_id);
            const isCurrent = currentIds.has(v.version_id);
            const isSeen = seenThen?.version_id === v.version_id;
            const prev = comparable.filter((c) => c.version_no < v.version_no && c.change_type !== "carry").at(-1);
            return (
              <li key={v.version_id} id={`v-${v.version_id}`} className="mem-sheet-slot" style={{ "--depth": Math.min(i, 4) } as CSSProperties}>
                <details
                  className={isCurrent && v.change_type !== "carry" ? "mem-sheet mem-v paper" : "mem-sheet mem-v"}
                  open={isCurrent || isSeen || cited === v.version_id}
                  data-cited={cited === v.version_id ? "1" : undefined}
                  data-change={v.change_type}
                  data-current={isCurrent ? "1" : undefined}
                  data-seen={isSeen ? "1" : undefined}
                  data-wrong={closer?.change_type === "correct" ? "1" : undefined}
                >
                  <summary className="mem-sheet-edge">
                    <VersionNo n={v.version_no} current={isCurrent} />
                    <ChangeTag type={v.change_type} E={E} />
                    <span className="mem-sheet-about">
                      <span className="sr-only">{M.valid}: </span>
                      <Period from={v.valid_from} to={v.valid_to} locale={locale} E={E} />
                    </span>
                    <span className="mem-sheet-rec">{fill(M.recordedShort, { date: fmtDay(v.sys_from, locale) })}</span>
                    {isCurrent && <span className="mem-badge">{M.stillCurrent}</span>}
                    {isSeen && (
                      <span className="mem-badge" data-tone="signal">
                        {M.seenBadge}
                      </span>
                    )}
                  </summary>
                  <div className="mem-sheet-body mem-v-body">
                    <p className="muted mem-v-head">
                      {E.changeHint[v.change_type]}
                      {v.content !== null && <span className="label">{E.epistemic[v.epistemic_status]}</span>}
                    </p>
                    {versionText(v)}
                    <dl className="mem-v-meta">
                      <div>
                        <dt>{M.valid}</dt>
                        <dd>
                          <Period from={v.valid_from} to={v.valid_to} locale={locale} E={E} />
                        </dd>
                      </div>
                      <div>
                        <dt>{M.recordedAt}</dt>
                        <dd>{fmtInstant(v.sys_from, locale)}</dd>
                      </div>
                      <div>
                        <dt>{M.supersededAt}</dt>
                        <dd>{v.sys_to ? fmtInstant(v.sys_to, locale) : M.notSuperseded}</dd>
                      </div>
                      <div>
                        <dt>{M.reason}</dt>
                        <dd dir={v.change_reason ? "auto" : undefined}>{v.change_reason ?? <span className="muted">{v.change_type === "carry" ? M.carryReason : E.feed.noReason}</span>}</dd>
                      </div>
                      <div>
                        <dt>{M.origin}</dt>
                        <dd>
                          <OriginTag row={v} E={E} />
                        </dd>
                      </div>
                      <div>
                        <dt>{M.source}</dt>
                        <dd>
                          {v.source_deleted ? (
                            <EvidenceMark kind="missing">{M.sourceDeleted}</EvidenceMark>
                          ) : v.source_id ? (
                            <span>
                              {sourceTitle.get(v.source_id) ? <span dir="auto">«{sourceTitle.get(v.source_id)}»</span> : M.sourceDoc}
                            </span>
                          ) : (
                            <span className="muted">{M.noSource}</span>
                          )}
                        </dd>
                      </div>
                    </dl>
                    {closer && (
                      <p className="mem-v-closed">
                        {closer.change_type === "correct"
                          ? fill(M.wasWrong, { n: closer.version_no })
                          : fill(M.closedBy, { change: E.change[closer.change_type], n: closer.version_no })}
                      </p>
                    )}
                    <div className="mem-v-actions">
                      {v.content !== null && v.change_type !== "carry" && prev && (
                        <Link className="btn btn-quiet" href={`?a=${prev.version_no}&b=${v.version_no}#diff`} scroll={false}>
                          {fill(M.compareWith, { n: prev.version_no })}
                        </Link>
                      )}
                      {v.content !== null && !v.redacted_at && (
                        <ConfirmAction
                          action={redactVersionAction}
                          hidden={{ id: v.version_id }}
                          trigger={fill(M.redact, { n: v.version_no })}
                          title={fill(M.danger.redactTitle, { n: v.version_no })}
                          text={M.danger.redactText}
                          note={M.danger.backupNote}
                          confirm={M.danger.redactConfirm}
                          cancel={M.danger.cancel}
                          errors={M.errors}
                        />
                      )}
                    </div>
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      </section>

      {/* 03 · Version diff */}
      <section className="mem-section" id="diff" aria-labelledby="mem-diff">
        <SectionHead id="mem-diff" index="02" label={M.diff.label} />
        {!pair || !va || !vb ? (
          <p className="muted">{M.diff.nothing}</p>
        ) : (
          <>
            <form method="get" action="#diff" className="mem-diff-form">
              {tt.at && (
                <>
                  <input type="hidden" name="mode" value={tt.mode} />
                  <input type="hidden" name="at" value={tt.at} />
                </>
              )}
              {(["a", "b"] as const).map((side) => (
                <div className="field" key={side}>
                  <label htmlFor={`diff-${side}`} className="label">
                    {side === "a" ? M.diff.before : M.diff.after}
                  </label>
                  <select id={`diff-${side}`} name={side} className="field-control" defaultValue={side === "a" ? pair.a : pair.b}>
                    {comparable.map((v) => (
                      <option key={v.version_id} value={v.version_no}>
                        {versionLabel(v)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              <button type="submit" className="btn btn-line">
                {M.diff.show}
              </button>
            </form>
            <DiffView a={va} b={vb} locale={locale} t={t} />
          </>
        )}
      </section>

      {/* 04 · Record a change */}
      {memory.status === "active" && (
        <section className="mem-section" aria-labelledby="mem-change-sec">
          <SectionHead id="mem-change-sec" index="03" label={M.change.label} />
          <details className="mem-details mem-change-fold">
            <summary className="btn btn-line">{M.change.open}</summary>
            <ChangeForm
            headingId="mem-change-sec"
            locale={locale}
            memoryId={id}
            expectedVersion={latestVersionNo(history)}
            current={latest && latest.title && latest.content ? { title: latest.title, content: latest.content, validFrom: latest.valid_from, epistemic: latest.epistemic_status } : null}
            today={todayUTC()}
            L={M}
            E={E}
          />
          </details>
        </section>
      )}

      {/* 05 · Conflicts */}
      <section className="mem-section" aria-labelledby="mem-conflicts">
        <SectionHead id="mem-conflicts" index="04" label={M.conflicts.label}>
          <Link className="mem-link" href={`/${locale}/evolution/conflicts`}>
            {M.conflicts.open}
          </Link>
        </SectionHead>
        {conflicts.length === 0 ? (
          <p className="muted">{M.conflicts.none}</p>
        ) : (
          <ul className="mem-conflicts">
            {conflicts.map((c) => {
              const mine = c.a?.memory_id === id ? c.a : c.b;
              const other = mine === c.a ? c.b : c.a;
              return (
                <li key={c.id} data-status={c.status}>
                  <ConflictLabel relation={c.relation} kind={c.kind} closed={c.status !== "open"} E={E} />{" "}
                  <span className="muted">{E.conflicts.status[c.status]}</span>
                  <span>
                    {mine && <VersionNo n={mine.version_no} />}
                    {" ↔ "}
                    {other ? (
                      <Link className="mem-link" href={`/${locale}/memories/${other.memory_id}`}>
                        <bdi dir="auto">{other.title ?? E.feed.redacted}</bdi> · <bdi>v{other.version_no}</bdi>
                      </Link>
                    ) : (
                      <span className="muted">{E.conflicts.versionGone}</span>
                    )}
                  </span>
                  {c.explanation && <span className="muted" dir="auto">{c.explanation}</span>}
                  {c.status !== "open" && c.resolution && (
                    <span>
                      <span className="label">{E.conflicts.decision}</span> <bdi dir="auto">{c.resolution}</bdi>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <details className="mem-details">
          <summary className="btn btn-quiet">{M.flag.label}</summary>
          <FlagConflictForm
            mine={current.map((v) => ({ id: v.version_id, label: versionLabel(v) }))}
            others={otherOptions}
            L={M}
            E={E}
          />
        </details>
      </section>

      {/* 06 · Permanent deletion (destructive → explicit confirm) */}
      <section className="mem-section mem-danger" aria-labelledby="mem-danger">
        <SectionHead id="mem-danger" index="05" label={M.danger.label} />
        <p className="field-hint">{M.danger.deleteText}</p>
        <ConfirmAction
          action={deleteMemoryAndLeaveAction}
          hidden={{ id, confirm: "delete", lang: locale }}
          trigger={M.danger.deleteOpen}
          title={M.danger.deleteTitle}
          text={M.danger.deleteText}
          note={M.danger.backupNote}
          confirm={M.danger.deleteConfirm}
          cancel={M.danger.cancel}
          errors={M.errors}
          triggerClassName="btn btn-line mem-danger-trigger"
        />
      </section>
    </article>
  );
}

function DiffView({ a, b, locale, t }: { a: HistoryRow; b: HistoryRow; locale: Locale; t: Dictionary }) {
  const E = t.evolution;
  const M = t.memory;
  const content = diffWords(a.content ?? "", b.content ?? "");
  const titleChanged = (a.title ?? "") !== (b.title ?? "");
  const periodChanged = a.valid_from !== b.valid_from || a.valid_to !== b.valid_to;
  const same = !titleChanged && content.stats.insertedWords + content.stats.deletedWords === 0 && content.ops.every((o) => o.op === "equal");
  return (
    <div className="mem-diff paper" aria-live="polite">
      <p className="mem-diff-head">
        <VersionNo n={a.version_no} /> {arrow(locale)} <VersionNo n={b.version_no} />
        <ChangeTag type={b.change_type} E={E} />
        {b.change_reason && <span dir="auto">{b.change_reason}</span>}
      </p>
      <p className="label">
        {fill(M.diff.summary, { ins: fmtNumber(content.stats.insertedWords, locale), del: fmtNumber(content.stats.deletedWords, locale) })}
      </p>
      <p className="field-hint">{M.diff.legend}</p>
      {titleChanged && (
        <div className="mem-diff-part">
          <h3 className="label">{M.diff.title}</h3>
          <DiffText ops={diffWords(a.title ?? "", b.title ?? "").ops} M={M} />
        </div>
      )}
      <div className="mem-diff-part">
        <h3 className="label">{M.diff.content}</h3>
        {same ? <p className="muted">{M.diff.same}</p> : <DiffText ops={content.ops} M={M} />}
        {content.stats.coarse && <p className="field-hint">{M.diff.coarse}</p>}
      </div>
      {periodChanged && (
        <div className="mem-diff-part">
          <h3 className="label">{M.diff.period}</h3>
          <p>
            <del className="diff-del">
              <span className="sr-only">{M.diff.removed}: </span>
              <Period from={a.valid_from} to={a.valid_to} locale={locale} E={E} />
            </del>{" "}
            <ins className="diff-ins">
              <span className="sr-only">{M.diff.added}: </span>
              <Period from={b.valid_from} to={b.valid_to} locale={locale} E={E} />
            </ins>
          </p>
        </div>
      )}
    </div>
  );
}
