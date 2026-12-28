"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/Field";
import { createSessionAction } from "@/lib/council/actions";

type Labels = {
  questionLabel: string;
  questionPlaceholder: string;
  questionHint: string;
  submit: string;
  submitting: string;
  errors: { validation: string; failed: string; rate_limited: string };
  modes: { legend: string; full: string; fullHint: string; light: string; lightHint: string };
};

export function NewSessionForm({ locale, labels: L }: { locale: string; labels: Labels }) {
  const [state, action, pending] = useActionState(createSessionAction, undefined);
  return (
    <form action={action} className="council-ask">
      <input type="hidden" name="locale" value={locale} />
      <TextArea
        id="council-q"
        name="question"
        label={L.questionLabel}
        placeholder={L.questionPlaceholder}
        hint={L.questionHint}
        error={state?.error ? L.errors[state.error] : undefined}
        defaultValue={state?.question}
        rows={3}
        minLength={5}
        maxLength={2000}
        required
        dir="auto"
      />
      <fieldset className="council-modes">
        <legend className="label">{L.modes.legend}</legend>
        {(["light", "full"] as const).map((m) => (
          <label key={m} className="council-mode">
            <input type="radio" name="mode" value={m} defaultChecked={m === "light"} />
            <span>
              <span>{L.modes[m]}</span>
              <span className="field-hint">{m === "full" ? L.modes.fullHint : L.modes.lightHint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div>
        <Button type="submit" variant="solid" disabled={pending} aria-busy={pending}>
          {pending ? L.submitting : L.submit}
        </Button>
      </div>
    </form>
  );
}
