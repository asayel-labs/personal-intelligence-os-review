"use client";

import { useState } from "react";
import { IntakePanel } from "@/components/inbox/IntakePanel";
import type { InboxLabels } from "@/components/inbox/format";
import { extractForOnboardingAction } from "@/lib/onboarding/actions";
import type { Locale } from "@/lib/i18n/config";
import { StepControls } from "./StepControls";
import type { OnboardingLabels } from "./types";

const extractImport = (sourceId: string) => extractForOnboardingAction(sourceId, "import");

/**
 * Step 3: the Inbox intake panel itself (paste or upload, same server actions). Its extraction is
 * recorded for the single review screen of step 4, so the per-batch review link is hidden here.
 */
export function ImportStep({
  locale,
  labels: O,
  inbox,
  ai,
  alreadyDone,
}: {
  locale: Locale;
  labels: OnboardingLabels;
  inbox: InboxLabels;
  ai: boolean;
  alreadyDone: boolean;
}) {
  const [added, setAdded] = useState(false);
  return (
    <div className="onb-body">
      <div className="onb-import">
        <IntakePanel
          locale={locale}
          labels={inbox}
          ai={ai}
          extract={extractImport}
          showReviewLink={false}
          index="03"
          onDone={(o) => {
            if (o.stored) setAdded(true);
          }}
        />
      </div>
      {added && (
        <p className="onb-note" role="status">
          {O.import.added}
        </p>
      )}
      <StepControls step="import" locale={locale} labels={O} showContinue={added || alreadyDone} />
    </div>
  );
}
