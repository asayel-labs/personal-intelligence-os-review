"use client";

import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { SectionHead } from "@/components/ui/State";
import type { BatchView } from "@/lib/ingest/queries";
import type { Locale } from "@/lib/i18n/config";
import { fmt, fmtDay, type InboxLabels } from "./format";
import { ReviewActions, ReviewItems, useReview, type BatchContext } from "./Review";

export type { BatchContext };

/**
 * One review batch on one screen: every proposal with its quoted evidence,
 * inline edits, a per-item include box, ONE primary action "Approve selected" and one
 * "Reject unselected". No per-item confirmation dialogs. Used by the Inbox and by Dream.
 */
export function BatchReview({ batch, locale, labels: L, context: C }: { batch: BatchView; locale: Locale; labels: InboxLabels; context?: BatchContext }) {
  const R = L.review;
  const review = useReview([batch], locale, L);
  const sourceTitle = batch.source?.title ?? R.deletedSource;

  return (
    <div className="ibx-review">
      <Link href={C?.back.href ?? `/${locale}/inbox`} className="btn btn-quiet ibx-back">
        <Icon name="arrow" />
        {C?.back.label ?? R.back}
      </Link>

      <section className="ibx-batch paper" aria-labelledby="ibx-batch-h">
        <SectionHead label={R.label} />
        <header className="ibx-batch-head">
          <h2 id="ibx-batch-h" className="display display-sm">
            {C ? (
              C.heading
            ) : (
              <>
                <span className="ibx-from">{R.from}</span> <bdi>{sourceTitle}</bdi>
              </>
            )}
          </h2>
          <p className="label">
            {fmt(C?.meta ?? R.meta, { n: batch.items.length }, locale)} ·{" "}
            <time dateTime={batch.createdAt} suppressHydrationWarning>
              {fmtDay(batch.createdAt, locale)}
            </time>
          </p>
          {(C?.notes ?? [R.aiNote, R.quoteNote]).map((n) => (
            <p key={n} className="ibx-note">
              {n}
            </p>
          ))}
        </header>

        <ReviewItems batch={batch} review={review} locale={locale} labels={L} context={C} />
        <ReviewActions review={review} total={batch.items.length} locale={locale} labels={L} />
      </section>
    </div>
  );
}
