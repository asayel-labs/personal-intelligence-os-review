"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { onboardingStepAction, type StepFormState } from "@/lib/onboarding/actions";
import type { Step } from "@/lib/onboarding/state";
import type { Locale } from "@/lib/i18n/config";
import type { OnboardingLabels } from "./types";

/**
 * Back / skip / continue for one step, as one small form: the pressed button sends `op`, the
 * server applies it only if `step` is still the current step (a double click never skips twice).
 * Works without JavaScript too (plain form post to a Server Action).
 */
export function StepControls({
  step,
  locale,
  labels: O,
  showContinue = true,
  continueLabel,
  showBack = true,
  goto,
}: {
  step: Step;
  locale: Locale;
  labels: OnboardingLabels;
  showContinue?: boolean;
  continueLabel?: string;
  showBack?: boolean;
  /** Language chosen in step 1: continuing reopens the flow in that language. */
  goto?: Locale;
}) {
  const A = O.actions;
  const [state, action, pending] = useActionState<StepFormState, FormData>(onboardingStepAction, undefined);
  return (
    <form action={action} className="onb-controls" aria-busy={pending}>
      <input type="hidden" name="step" value={step} />
      <input type="hidden" name="lang" value={locale} />
      {goto && <input type="hidden" name="goto" value={goto} />}
      <div className="onb-controls-main">
        {showContinue && (
          <Button id="onb-continue" type="submit" name="op" value="next" variant="solid" disabled={pending}>
            {pending ? A.working : (continueLabel ?? A.continue)}
            <Icon name="arrow" flip />
          </Button>
        )}
        <Button id="onb-skip" type="submit" name="op" value="skip" variant="line" disabled={pending}>
          {A.skip}
        </Button>
        {showBack && (
          <Button id="onb-back" type="submit" name="op" value="back" variant="quiet" disabled={pending}>
            {A.back}
          </Button>
        )}
      </div>
      <Button id="onb-skip-all" type="submit" name="op" value="skip_all" variant="quiet" className="onb-skip-all" disabled={pending}>
        {A.skipAll}
      </Button>
      <p className="field-error onb-controls-error" role="alert">
        {state?.error ? A.failed : ""}
      </p>
    </form>
  );
}
