"use client";

import { ReviewActions, ReviewItems, useReview } from "@/components/inbox/Review";
import { fmt, type InboxLabels } from "@/components/inbox/format";
import { SectionHead } from "@/components/ui/State";
import type { BatchView } from "@/lib/ingest/queries";
import type { Locale } from "@/lib/i18n/config";
import { StepControls } from "./StepControls";
import type { OnboardingLabels } from "./types";

/**
 * Step 4: ONE review screen for everything extracted in steps 1 and 3. Each source keeps
 * its own review batch (one per source), so the batches are shown together on one paper
 * surface with ONE "approve selected" action that applies them in turn (useReview). No per-item
 * dialogs; anything left undecided stays in the Inbox.
 */
export function ReviewStep({
  locale,
  labels: O,
  inbox: L,
  batches,
}: {
  locale: Locale;
  labels: OnboardingLabels;
  inbox: InboxLabels;
  batches: BatchView[];
}) {
  const R = O.review;
  const review = useReview(batches, locale, L);
  const total = batches.reduce((n, b) => n + b.items.length, 0);

  return (
    <div className="onb-body">
      <section className="ibx-batch paper onb-review" aria-labelledby="onb-review-h">
        <SectionHead id="onb-review-h" label={R.label} />
        <header className="ibx-batch-head">
          <p className="label">{fmt(R.meta, { n: total, m: batches.length }, locale)}</p>
          <p className="ibx-note">{L.review.aiNote}</p>
          <p className="ibx-note">{L.review.quoteNote}</p>
        </header>
        {batches.map((b) => (
          <section key={b.id} className="onb-review-group" aria-labelledby={`onb-review-${b.id}`}>
            <h3 id={`onb-review-${b.id}`} className="onb-review-from">
              <span className="label">{R.from}</span> <bdi>{b.source?.title ?? L.review.deletedSource}</bdi>
            </h3>
            <ReviewItems batch={b} review={review} locale={locale} labels={L} />
          </section>
        ))}
        <ReviewActions review={review} total={total} locale={locale} labels={L} />
      </section>
      <p className="field-hint onb-leftover">{R.leftover}</p>
      <StepControls step="review" locale={locale} labels={O} />
    </div>
  );
}
