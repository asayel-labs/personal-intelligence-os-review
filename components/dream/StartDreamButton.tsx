"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { startDreamAction } from "@/lib/dream/actions";

type Labels = { start: string; starting: string; errors: Record<"rate_limited" | "failed" | "invalid", string> };

/** One action: starts a Dream (or reopens the one already running) and goes to its page. */
export function StartDreamButton({ locale, labels: L, describedBy }: { locale: string; labels: Labels; describedBy?: string }) {
  const [state, action, pending] = useActionState(startDreamAction, undefined);
  return (
    <form action={action} className="dream-start">
      <input type="hidden" name="locale" value={locale} />
      <Button type="submit" variant="solid" disabled={pending} aria-busy={pending} aria-describedby={describedBy}>
        <Icon name="moon" />
        {pending ? L.starting : L.start}
      </Button>
      <p className="field-error" role="status" aria-live="polite">
        {state?.error ? L.errors[state.error] : ""}
      </p>
    </form>
  );
}
