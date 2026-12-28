"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { TextArea, TextField } from "@/components/ui/Field";
import { DateField } from "@/components/ui/DateField";
import { Button } from "@/components/ui/Button";
import { recordChangeAction } from "@/lib/memory/actions";
import type { Locale } from "@/lib/i18n/config";
import { fill } from "@/components/evolution/format";
import { actionError, fieldError, type EvolutionDict, type MemoryDict } from "./labels";
import { useFormAction } from "./useFormAction";

type ChangeKind = "update" | "correct" | "retract";

/**
 * update / correct / retract. Passes the expected version so a stale page cannot
 * overwrite a newer change (SQLSTATE 40001 → friendly "reload" message).
 */
export function ChangeForm({
  locale,
  memoryId,
  expectedVersion,
  current,
  today,
  L,
  E,
  headingId,
}: {
  /** The section heading that names this form (the page already shows "Record a change" as an h2). */
  headingId: string;
  locale: Locale;
  memoryId: string;
  expectedVersion: number;
  /** Latest current version (prefills the form); null when nothing is current. */
  current: { title: string; content: string; validFrom: string; epistemic: string } | null;
  today: string;
  L: MemoryDict;
  E: EvolutionDict;
}) {
  const uid = useId();
  const router = useRouter();
  const { state, pending, formRef, onSubmit } = useFormAction(recordChangeAction);
  const [kind, setKind] = useState<ChangeKind>("update");
  const [validFrom, setValidFrom] = useState(today);
  const [touchedFrom, setTouchedFrom] = useState(false);

  const defaultFrom = (k: ChangeKind) => (k === "correct" && current ? current.validFrom.slice(0, 10) : today);
  const pick = (k: ChangeKind) => {
    setKind(k);
    if (!touchedFrom) setValidFrom(defaultFrom(k));
  };

  const err = (f: string) => fieldError(state, f, L);
  const failure = state?.error === "validation" ? L.errors.validation : actionError(state, L.errors);
  const C = L.change;

  return (
    <form ref={formRef} onSubmit={onSubmit} className="mem-form" aria-labelledby={headingId}>
      <input type="hidden" name="memoryId" value={memoryId} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />

      <fieldset className="mem-kinds">
        <legend className="label">{C.legend}</legend>
        {(["update", "correct", "retract"] as const).map((k) => (
          <label key={k} className="mem-kind">
            <input type="radio" name="changeType" value={k} checked={kind === k} onChange={() => pick(k)} />
            <span className="mem-kind-name">{C[k]}</span>
            <span className="mem-kind-hint">{C[`${k}Hint`]}</span>
          </label>
        ))}
      </fieldset>

      {kind !== "retract" && (
        <>
          <TextField id={`${uid}-title`} name="title" dir="auto" label={L.fields.title} defaultValue={current?.title ?? ""} required maxLength={300} error={err("title")} />
          <TextArea id={`${uid}-content`} name="content" dir="auto" label={L.fields.content} defaultValue={current?.content ?? ""} required maxLength={20000} rows={6} error={err("content")} />
          <div className="field">
            <label htmlFor={`${uid}-ep`} className="label">
              {L.fields.epistemic}
            </label>
            <select id={`${uid}-ep`} name="epistemic" className="field-control" defaultValue={current?.epistemic ?? "fact"}>
              {(Object.keys(E.epistemic) as (keyof EvolutionDict["epistemic"])[]).map((k) => (
                <option key={k} value={k}>
                  {E.epistemic[k]}
                </option>
              ))}
            </select>
          </div>
        </>
      )}

      <div className="mem-form-row">
        <DateField
          id={`${uid}-from`}
          name="validFrom"
          locale={locale}
          label={kind === "retract" ? C.retractFrom : L.fields.validFrom}
          hint={kind === "correct" ? C.correctFromHint : C.fromHint}
          required
          value={validFrom}
          onChange={(e) => {
            setTouchedFrom(true);
            setValidFrom(e.target.value);
          }}
          error={err("validFrom")}
        />
        <DateField id={`${uid}-to`} name="validTo" locale={locale} label={L.fields.validTo} hint={L.fields.validToHint} error={err("validTo")} />
      </div>

      <TextField id={`${uid}-reason`} name="reason" dir="auto" label={L.fields.reason} hint={L.fields.reasonHint} required maxLength={1000} error={err("reason")} />

      <div className="mem-form-actions">
        <Button type="submit" variant="solid" disabled={pending}>
          {pending ? L.saving : C.submit}
        </Button>
        <div className="mem-form-status" role="status" aria-live="polite">
          {state?.ok && (
            <p>
              {C.saved}
              {state.conflicts ? (
                <>
                  {" "}
                  {fill(C.conflicts, { n: state.conflicts })}{" "}
                  <Link href={`/${locale}/evolution/conflicts`} className="mem-link">
                    {C.reviewConflicts}
                  </Link>
                </>
              ) : null}
            </p>
          )}
          {failure && (
            <p className="field-error" role="alert">
              {failure}{" "}
              {state?.error === "stale" && (
                <button type="button" className="btn btn-quiet" onClick={() => router.refresh()}>
                  {C.reload}
                </button>
              )}
            </p>
          )}
        </div>
      </div>
    </form>
  );
}
