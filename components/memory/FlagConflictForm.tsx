"use client";

import { useId } from "react";
import { TextArea } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { flagConflictAction } from "@/lib/memory/actions";
import { actionError, fieldError, type EvolutionDict, type MemoryDict } from "./labels";
import { useFormAction } from "./useFormAction";

type Option = { id: string; label: string };

/** Manual conflict flag (detected_by = 'user'). Never resolves anything by itself. */
export function FlagConflictForm({ mine, others, L, E }: { mine: Option[]; others: Option[]; L: MemoryDict; E: EvolutionDict }) {
  const uid = useId();
  const { state, pending, formRef, onSubmit } = useFormAction(flagConflictAction);
  const F = L.flag;
  if (!mine.length || !others.length) return <p className="muted">{F.none}</p>;
  const failure = state?.error === "validation" ? L.errors.validation : actionError(state, L.errors);

  return (
    <form ref={formRef} onSubmit={onSubmit} className="mem-form">
      <div className="mem-form-row">
        <div className="field">
          <label htmlFor={`${uid}-a`} className="label">
            {F.mine}
          </label>
          <select id={`${uid}-a`} name="versionA" className="field-control" defaultValue={mine[0].id}>
            {mine.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${uid}-b`} className="label">
            {F.other}
          </label>
          <select id={`${uid}-b`} name="versionB" className="field-control" defaultValue={others[0].id}>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <fieldset className="mem-kinds">
        <legend className="label">{F.relation}</legend>
        {(["contradicts", "duplicates", "refines"] as const).map((r, i) => (
          <label key={r} className="mem-kind">
            <input type="radio" name="relation" value={r} defaultChecked={i === 0} />
            <span className="mem-kind-name">{E.conflicts.relation[r]}</span>
          </label>
        ))}
      </fieldset>
      <TextArea id={`${uid}-x`} name="explanation" label={F.explanation} required maxLength={2000} rows={3} error={fieldError(state, "explanation", L)} />
      <div className="mem-form-actions">
        <Button type="submit" variant="line" disabled={pending}>
          {F.submit}
        </Button>
        <div role="status" aria-live="polite" className="mem-form-status">
          {state?.ok && <p>{F.done}</p>}
          {failure && (
            <p className="field-error" role="alert">
              {failure}
            </p>
          )}
        </div>
      </div>
    </form>
  );
}
