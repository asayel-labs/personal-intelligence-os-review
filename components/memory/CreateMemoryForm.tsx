"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { TextArea, TextField } from "@/components/ui/Field";
import { DateField } from "@/components/ui/DateField";
import { Button } from "@/components/ui/Button";
import { createMemoryAction } from "@/lib/memory/actions";
import type { Locale } from "@/lib/i18n/config";
import { actionError, fieldError, type EvolutionDict, type MemoryDict } from "./labels";
import { useFormAction } from "./useFormAction";

export function CreateMemoryForm({ locale, L, E }: { locale: Locale; L: MemoryDict; E: EvolutionDict }) {
  const { state, pending, formRef, onSubmit } = useFormAction(createMemoryAction);
  const router = useRouter();

  useEffect(() => {
    if (state?.ok && state.id) {
      const flagged = state.conflicts ? `?flagged=${state.conflicts}` : "";
      router.push(`/${locale}/memories/${state.id}${flagged}`);
    }
  }, [state, locale, router]);

  const err = (f: string) => fieldError(state, f, L);
  const failure = state?.error && state.error !== "validation" ? actionError(state, L.errors) : state?.error ? L.errors.validation : undefined;

  return (
    <form ref={formRef} onSubmit={onSubmit} className="mem-form">
      <div className="mem-form-row">
        <div className="field">
          <label htmlFor="mem-kind" className="label">
            {L.fields.kind}
          </label>
          <select id="mem-kind" name="kind" className="field-control" defaultValue="project" aria-invalid={err("kind") ? true : undefined}>
            {(Object.keys(E.kind) as (keyof EvolutionDict["kind"])[]).map((k) => (
              <option key={k} value={k}>
                {E.kind[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="mem-epistemic" className="label">
            {L.fields.epistemic}
          </label>
          <select id="mem-epistemic" name="epistemic" className="field-control" defaultValue="fact" aria-describedby="mem-epistemic-hint">
            {(Object.keys(E.epistemic) as (keyof EvolutionDict["epistemic"])[]).map((k) => (
              <option key={k} value={k}>
                {E.epistemic[k]}
              </option>
            ))}
          </select>
          <p id="mem-epistemic-hint" className="field-hint">
            {L.fields.epistemicHint}
          </p>
        </div>
      </div>

      <TextField id="mem-title" name="title" dir="auto" label={L.fields.title} required maxLength={300} autoComplete="off" error={err("title")} />
      <TextArea id="mem-content" name="content" dir="auto" label={L.fields.content} hint={L.fields.contentHint} required maxLength={20000} rows={6} error={err("content")} />

      <div className="mem-form-row">
        <DateField id="mem-from" name="validFrom" locale={locale} label={L.fields.validFrom} hint={L.fields.validFromHint} error={err("validFrom")} />
        <DateField id="mem-to" name="validTo" locale={locale} label={L.fields.validTo} hint={L.fields.validToHint} error={err("validTo")} />
      </div>

      <TextField id="mem-reason" name="reason" dir="auto" label={L.fields.reason} hint={L.fields.reasonOptionalHint} maxLength={1000} error={err("reason")} />

      <div className="mem-form-actions">
        <Button type="submit" variant="solid" disabled={pending} aria-describedby={failure ? "mem-create-status" : undefined}>
          {pending ? L.saving : L.create}
        </Button>
        <p id="mem-create-status" className="field-error" role="alert">
          {failure ?? ""}
        </p>
      </div>
    </form>
  );
}
