"use client";

import { useEffect, useId, useRef } from "react";
import type { ActionState } from "@/lib/memory/actions";
import { useFormAction } from "./useFormAction";
import { actionError, type MemoryDict } from "./labels";

/**
 * Explicit confirmation for destructive actions only: a native <dialog> (focus trap,
 * Esc to cancel, focus returns to the trigger). Nothing happens until the confirm button.
 */
export function ConfirmAction({
  action,
  hidden,
  trigger,
  title,
  text,
  note,
  confirm,
  cancel,
  errors,
  triggerClassName = "btn btn-quiet mem-danger-trigger",
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  hidden: Record<string, string>;
  trigger: string;
  title: string;
  text: string;
  note?: string;
  confirm: string;
  cancel: string;
  /** Localized messages by error kind. */
  errors: MemoryDict["errors"];
  triggerClassName?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const uid = useId();
  const { state, pending, formRef, onSubmit } = useFormAction(action);

  useEffect(() => {
    if (state?.ok) ref.current?.close();
  }, [state]);

  const error = actionError(state, errors);

  return (
    <>
      <button type="button" className={triggerClassName} onClick={() => ref.current?.showModal()}>
        {trigger}
      </button>
      <dialog ref={ref} className="confirm" aria-labelledby={`${uid}-t`} aria-describedby={`${uid}-d`}>
        <form ref={formRef} onSubmit={onSubmit} className="confirm-body">
          {Object.entries(hidden).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <h2 id={`${uid}-t`} className="display display-sm">
            {title}
          </h2>
          <p id={`${uid}-d`}>{text}</p>
          {note && <p className="field-hint">{note}</p>}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="confirm-actions">
            <button type="button" className="btn btn-line" onClick={() => ref.current?.close()} autoFocus>
              {cancel}
            </button>
            <button type="submit" className="btn btn-danger" disabled={pending}>
              {confirm}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
