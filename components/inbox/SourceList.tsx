"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { EmptyState, SectionHead } from "@/components/ui/State";
import { deleteSourceAction, dependentsAction, embedAction, extractAction } from "@/lib/ingest/actions";
import type { SourceSummary } from "@/lib/ingest/queries";
import type { Dependent } from "@/lib/ingest/service";
import type { Locale } from "@/lib/i18n/config";
import { fmt, fmtDay, type InboxLabels } from "./format";

type Confirm = { source: SourceSummary; state: "checking" | "ready" | "failed"; dependents: Dependent[] };

const SOURCES_OPEN = 6; // the newest stay on the desk; the rest wait one click away

/** Stored sources with their derived status, plus retry, extract and delete (destructive, confirmed). */
export function SourceList({
  sources,
  locale,
  labels: L,
  ai,
  index = "03",
}: {
  sources: SourceSummary[];
  locale: Locale;
  labels: InboxLabels;
  ai: boolean;
  index?: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string>("");
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [showAll, setShowAll] = useState(false);
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const S = L.sources;

  useEffect(() => {
    if (confirm?.state === "ready" || confirm?.state === "failed") confirmHeading.current?.focus();
  }, [confirm?.state]);

  async function retryEmbed(s: SourceSummary) {
    setBusy(s.id);
    setMessage("");
    try {
      const r = await embedAction(s.id);
      const errors = L.errors;
      setMessage(
        r.error === "unavailable" ? errors.embedUnavailable : r.error === "rate_limited" ? errors.embedRateLimited : r.error ? errors.embedFailed
          : fmt(L.steps.embedded, { n: r.embedded, m: r.total }, locale),
      );
    } catch {
      setMessage(L.errors.network);
    } finally {
      setBusy(null);
    }
  }

  async function extract(s: SourceSummary) {
    setBusy(s.id);
    setMessage("");
    try {
      const r = await extractAction(s.id);
      if (r.ok) {
        const parts = [r.proposals > 0 ? fmt(L.steps.extracted, { n: r.proposals }, locale) : L.steps.noneFound];
        const dropped = r.dropped.noQuote + r.dropped.linksNoQuote;
        if (dropped) parts.push(fmt(L.steps.dropped, { n: dropped }, locale));
        if (r.totalChunks > r.analysedChunks) parts.push(fmt(L.steps.partial, { n: r.analysedChunks, m: r.totalChunks }, locale));
        setMessage(parts.join(" "));
      } else {
        setMessage(
          r.error === "unavailable" ? L.ai.unavailable : r.error === "already_extracted" ? L.errors.alreadyExtracted
            : r.error === "rate_limited" ? L.errors.extractRateLimited : L.errors.extractFailed,
        );
      }
    } catch {
      setMessage(L.errors.network);
    } finally {
      setBusy(null);
    }
  }

  async function askDelete(s: SourceSummary) {
    setMessage("");
    setConfirm({ source: s, state: "checking", dependents: [] });
    try {
      const r = await dependentsAction(s.id);
      setConfirm((c) => (c?.source.id === s.id ? { ...c, state: r.ok ? "ready" : "failed", dependents: r.dependents } : c));
    } catch {
      setConfirm((c) => (c?.source.id === s.id ? { ...c, state: "failed" } : c));
    }
  }

  async function doDelete(s: SourceSummary) {
    setBusy(s.id);
    try {
      const r = await deleteSourceAction({ sourceId: s.id, confirm: "delete" });
      setConfirm(null);
      setMessage(!r.ok ? L.remove.failed : r.storageRemoved === false ? L.remove.storageFailed : L.remove.done);
    } catch {
      setMessage(L.errors.network);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="ibx-sources" aria-labelledby="ibx-sources-h">
      <SectionHead id="ibx-sources-h" index={index} label={S.label} />
      <p className="ibx-live" role="status" aria-live="polite">
        {message}
      </p>
      {sources.length === 0 ? (
        <EmptyState title={S.emptyTitle} text={S.emptyText} />
      ) : (
        <ul className="ibx-source-list">
          {sources.map((s, i) => {
            const isBusy = busy === s.id;
            const decided = s.pending + s.approved + s.rejected;
            return (
              <li key={s.id} className="ibx-source" data-later={i >= SOURCES_OPEN && !showAll && confirm?.source.id !== s.id ? "1" : undefined}>
                <div className="ibx-source-main">
                  <p className="ibx-source-title">
                    <bdi>{s.title}</bdi>
                  </p>
                  <p className="ibx-source-meta label">
                    <span>{s.kind === "note" ? S.note : s.kind === "chat" ? S.chat : S.upload}</span>
                    <time dateTime={s.ingestedAt} suppressHydrationWarning>
                      {fmtDay(s.ingestedAt, locale)}
                    </time>
                  </p>
                  <p className="ibx-source-status">
                    {/* Passages and indexing only mean something with a provider; in free mode they are noise. */}
                    {ai && <span>{fmt(S.chunks, { n: s.chunks }, locale)}</span>}
                    {ai && <span data-tone={s.embedded < s.chunks ? "warn" : undefined}>{fmt(S.embedded, { n: s.embedded, m: s.chunks }, locale)}</span>}
                    {!s.batchId ? (
                      <span>{S.notExtracted}</span>
                    ) : decided === 0 ? (
                      <span>{S.noCandidates}</span>
                    ) : (
                      <>
                        {s.pending > 0 && <span data-tone="pending">{fmt(S.pendingN, { n: s.pending }, locale)}</span>}
                        {s.approved > 0 && <span>{fmt(S.approvedN, { n: s.approved }, locale)}</span>}
                        {s.rejected > 0 && <span>{fmt(S.rejectedN, { n: s.rejected }, locale)}</span>}
                      </>
                    )}
                  </p>
                </div>
                <div className="ibx-source-actions">
                  {s.batchId && decided > 0 && (
                    <Link href={`/${locale}/inbox?batch=${s.batchId}`} className="btn btn-line">
                      {S.review}
                    </Link>
                  )}
                  {ai && s.embedded < s.chunks && (
                    <Button variant="line" onClick={() => retryEmbed(s)} disabled={isBusy}>
                      {isBusy ? S.working : S.retryEmbed}
                    </Button>
                  )}
                  {!s.batchId && ai && s.chunks > 0 && (
                    <Button variant="line" onClick={() => extract(s)} disabled={isBusy}>
                      {isBusy ? S.working : S.extract}
                    </Button>
                  )}
                  <Button variant="quiet" onClick={() => askDelete(s)} disabled={isBusy} aria-expanded={confirm?.source.id === s.id}>
                    {S.delete}
                  </Button>
                </div>

                {confirm?.source.id === s.id && (
                  <div className="ibx-confirm" role="group" aria-labelledby={`ibx-del-${s.id}`}>
                    <h3 id={`ibx-del-${s.id}`} className="ibx-confirm-title" tabIndex={-1} ref={confirmHeading}>
                      {fmt(L.remove.title, { t: s.title }, locale)}
                    </h3>
                    {confirm.state === "checking" && (
                      <p role="status" aria-live="polite">
                        {L.remove.checking}
                      </p>
                    )}
                    {confirm.state === "failed" && <p role="alert">{L.remove.checkFailed}</p>}
                    {confirm.state === "ready" && (
                      <>
                        {confirm.dependents.length === 0 ? (
                          <p>{L.remove.none}</p>
                        ) : (
                          <>
                            <p>{L.remove.some}</p>
                            <ul className="ibx-dependents">
                              {confirm.dependents.map((d) => (
                                <li key={d.memoryId}>
                                  <bdi>{d.title ?? L.remove.untitled}</bdi>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                        <p className="field-hint">{L.remove.explain}</p>
                      </>
                    )}
                    <div className="ibx-confirm-actions">
                      <Button variant="solid" className="ibx-danger" onClick={() => doDelete(s)} disabled={confirm.state !== "ready" || isBusy}>
                        {isBusy ? S.working : L.remove.confirm}
                      </Button>
                      <Button variant="line" onClick={() => setConfirm(null)} disabled={isBusy}>
                        {L.remove.cancel}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {sources.length > SOURCES_OPEN && !showAll && (
        <Button variant="quiet" className="ibx-more" onClick={() => setShowAll(true)}>
          {fmt(S.showAll, { n: sources.length - SOURCES_OPEN }, locale)}
        </Button>
      )}
    </section>
  );
}
