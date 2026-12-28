"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/Field";
import { PipelineProgress, usePipeline, type PipelineOutcome } from "@/components/inbox/Pipeline";
import { fmt, type InboxLabels } from "@/components/inbox/format";
import { extractForOnboardingAction, introAction } from "@/lib/onboarding/actions";
import { INTRO_MAX_CHARS } from "@/lib/onboarding/state";
import { activeLocales, type Locale } from "@/lib/i18n/config";
import { StepControls } from "./StepControls";
import type { OnboardingLabels } from "./types";

const extractIntro = (sourceId: string) => extractForOnboardingAction(sourceId, "intro");

/**
 * Step 1: a short introduction + preferred language. The text goes through the Inbox pipeline
 * (stored as a note source → indexed → extraction proposes a person memory and skills); nothing
 * becomes knowledge until the review step. Continuing reopens the flow in the chosen language.
 */
export function IntroStep({
  locale,
  labels: O,
  inbox,
  ai,
  defaultLanguage,
  alreadyDone,
}: {
  locale: Locale;
  labels: OnboardingLabels;
  inbox: InboxLabels;
  ai: boolean;
  defaultLanguage: Locale;
  /** The step was done before (back from a later step, or extraction already recorded): continuing is allowed. */
  alreadyDone: boolean;
}) {
  const I = O.intro;
  const [text, setText] = useState("");
  const [language, setLanguage] = useState<Locale>(defaultLanguage);
  const [error, setError] = useState("");
  const [localeFailed, setLocaleFailed] = useState(false);
  const [outcome, setOutcome] = useState<PipelineOutcome | null>(null);
  const pipe = usePipeline({ labels: inbox, locale, ai, extract: extractIntro });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pipe.running) return;
    setError("");
    if (!text.trim()) return setError(I.empty);
    if (text.trim().length > INTRO_MAX_CHARS) return setError(fmt(I.tooLong, { n: INTRO_MAX_CHARS }, locale));
    const fd = new FormData();
    fd.set("lang", locale);
    fd.set("language", language);
    fd.set("text", text);
    setLocaleFailed(false);
    const result = await pipe.run(
      async () => {
        const r = await introAction(fd);
        if (r.ok && r.localeSaved === false) setLocaleFailed(true);
        return r;
      },
      () => setText(""),
    );
    setOutcome(result);
  }

  const stored = Boolean(outcome?.stored);

  return (
    <div className="onb-body">
      <form className="onb-form" onSubmit={submit} noValidate>
        <TextArea
          id="onb-intro-text"
          name="text"
          label={I.textLabel}
          placeholder={I.placeholder}
          hint={fmt(I.hint, { n: INTRO_MAX_CHARS }, locale)}
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={INTRO_MAX_CHARS}
          disabled={pipe.running}
          dir="auto"
        />
        {/* One served language: nothing to choose, the value is still sent. */}
        {activeLocales.length > 1 ? (
          <fieldset className="onb-choice-group" aria-describedby="onb-lang-hint">
            <legend className="label">{I.languageLabel}</legend>
            <div className="onb-choices">
              {activeLocales.map((l) => (
                <label key={l} className="onb-choice" htmlFor={`onb-lang-${l}`}>
                  <input
                    id={`onb-lang-${l}`}
                    type="radio"
                    name="language"
                    value={l}
                    checked={language === l}
                    onChange={() => setLanguage(l)}
                    disabled={pipe.running}
                  />
                  <span lang={l}>{I.languages[l]}</span>
                </label>
              ))}
            </div>
            <p id="onb-lang-hint" className="field-hint">
              {I.languageHint}
            </p>
          </fieldset>
        ) : (
          <input type="hidden" name="language" value={language} />
        )}
        <div className="onb-form-actions">
          <Button id="onb-intro-submit" type="submit" variant={stored || alreadyDone ? "line" : "solid"} disabled={pipe.running}>
            {pipe.running ? I.working : I.submit}
          </Button>
        </div>
        <p className="field-error" role="alert">
          {error}
        </p>
      </form>

      {pipe.steps && (
        <PipelineProgress steps={pipe.steps} running={pipe.running} labels={inbox}>
          {stored && <p className="onb-note">{I.done}</p>}
          {localeFailed && <p className="onb-note" data-tone="warn">{I.localeFailed}</p>}
        </PipelineProgress>
      )}

      <StepControls
        step="intro"
        locale={locale}
        labels={O}
        showContinue={stored || alreadyDone}
        showBack={false}
        goto={stored && !localeFailed && language !== locale ? language : undefined}
      />
    </div>
  );
}
