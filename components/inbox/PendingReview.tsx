"use client";

import Link from "next/link";
import type { BatchView } from "@/lib/ingest/queries";
import type { Locale } from "@/lib/i18n/config";
import { fmt, fmtDay, type InboxLabels } from "./format";
import { ReviewActions, ReviewItems, useReview } from "./Review";

/**
 * The Inbox opens on what waits for a decision: every pending extraction batch on one
 * screen, each proposal with its information, reason and source quote, an include box and an
 * edit; ONE approve-selected and ONE reject-unselected for all of them. Nothing is applied here
 * without that action; each batch keeps its own page for a closer look.
 */
export function PendingReview({ batches, locale, labels: L }: { batches: BatchView[]; locale: Locale; labels: InboxLabels }) {
  const R = L.review;
  const review = useReview(batches, locale, L);
  const total = batches.reduce((n, b) => n + b.items.length, 0);
  return (
    <section className="ibx-pending-review paper" aria-labelledby="ibx-pr-h">
      <header className="ibx-batch-head">
        <h2 id="ibx-pr-h" className="display display-sm">
          {L.pending.label}
        </h2>
        <p className="ibx-note">{R.aiNote}</p>
      </header>
      {batches.map((b) => (
        <div key={b.id} className="ibx-pr-batch">
          <p className="label ibx-pr-from">
            <span>{R.from}</span> <bdi>{b.source?.title ?? R.deletedSource}</bdi> ·{" "}
            <time dateTime={b.createdAt} suppressHydrationWarning>
              {fmtDay(b.createdAt, locale)}
            </time>{" "}
            ·{" "}
            <Link href={`/${locale}/inbox?batch=${b.id}`} className="ibx-inline-link">
              {fmt(L.pending.count, { n: b.items.filter((i) => i.status === "pending" && !i.redacted).length }, locale)}
            </Link>
          </p>
          <ReviewItems batch={b} review={review} locale={locale} labels={L} />
        </div>
      ))}
      <ReviewActions review={review} total={total} locale={locale} labels={L} />
    </section>
  );
}
