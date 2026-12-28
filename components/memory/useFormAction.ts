"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from "react";
import type { ActionState } from "@/lib/memory/actions";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/**
 * useActionState without React's automatic form reset: a validation error keeps what the user
 * typed. After a successful action the form is reset to its (re-rendered) default values.
 */
export function useFormAction(action: Action) {
  const [state, dispatch, pending] = useActionState<ActionState, FormData>(action, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => dispatch(fd));
  }

  return { state, pending, formRef, onSubmit };
}
