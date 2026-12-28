"use client";

import { useId } from "react";
import { TextArea } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { resolveConflictAction } from "@/lib/memory/actions";
import { actionError, fieldError, type EvolutionDict, type MemoryDict } from "@/components/memory/labels";
import { useFormAction } from "@/components/memory/useFormAction";

/** Resolution is always a written user decision; not destructive, so no confirm step. */
export function ResolveConflictForm({ conflictId, E, M }: { conflictId: string; E: EvolutionDict; M: MemoryDict }) {
  const uid = useId();
  const { state, pending, formRef, onSubmit } = useFormAction(resolveConflictAction);
  const C = E.conflicts;
  const failure = state?.error === "validation" ? M.errors.validation : actionError(state, M.errors);
  return (
    <form ref={formRef} onSubmit={onSubmit} className="conf-resolve" aria-labelledby={`${uid}-h`}>
      <h3 id={`${uid}-h`} className="label">
        {C.resolve}
      </h3>
      <input type="hidden" name="id" value={conflictId} />
      <fieldset className="mem-kinds">
        <legend className="sr-only">{C.statusLegend}</legend>
        {(["resolved", "dismissed"] as const).map((s, i) => (
          <label key={s} className="mem-kind">
            <input type="radio" name="status" value={s} defaultChecked={i === 0} />
            <span className="mem-kind-name">{C[s]}</span>
            <span className="mem-kind-hint">{C[`${s}Hint`]}</span>
          </label>
        ))}
      </fieldset>
      <TextArea
        id={`${uid}-r`}
        name="resolution"
        label={C.resolution}
        placeholder={C.resolutionPlaceholder}
        required
        maxLength={1000}
        rows={2}
        error={fieldError(state, "resolution", M)}
      />
      <div className="mem-form-actions">
        <Button type="submit" variant="line" disabled={pending}>
          {C.submit}
        </Button>
        {failure && (
          <p className="field-error" role="alert">
            {failure}
          </p>
        )}
      </div>
    </form>
  );
}
