"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/Button";
import { onboardingStepAction, type StepFormState } from "@/lib/onboarding/actions";
import type { Step } from "@/lib/onboarding/state";
import type { Locale } from "@/lib/i18n/config";

/** "Start the steps again" after finishing: resets progress only (nothing that was saved is removed). */
export function StepRestart({ step, locale, label, failed }: { step: Step; locale: Locale; label: string; failed: string }) {
  const [state, action, pending] = useActionState<StepFormState, FormData>(onboardingStepAction, undefined);
  return (
    <form action={action} className="onb-restart">
      <input type="hidden" name="step" value={step} />
      <input type="hidden" name="lang" value={locale} />
      <Button id="onb-restart" type="submit" name="op" value="restart" variant="quiet" disabled={pending}>
        {label}
      </Button>
      <p className="field-error" role="alert">
        {state?.error ? failed : ""}
      </p>
    </form>
  );
}
