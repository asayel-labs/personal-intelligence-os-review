"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/Button";
import { createSessionAction } from "@/lib/council/actions";

/** A stopped session cannot be extended past its bounds; a new one starts with a fresh budget. */
export function RestartForm({ question, locale, label, mode, fresh }: { question: string; locale: string; label: string; mode: "full" | "light"; fresh?: boolean }) {
  const [, action, pending] = useActionState(createSessionAction, undefined);
  return (
    <form action={action} className="cr-restart">
      <input type="hidden" name="question" value={question} />
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="mode" value={mode} />
      {fresh && <input type="hidden" name="fresh" value="1" />}
      <Button type="submit" variant="line" disabled={pending} aria-busy={pending}>
        {label}
      </Button>
    </form>
  );
}
