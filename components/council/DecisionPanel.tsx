"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/Field";
import { approveDecisionAction, rejectDecisionAction } from "@/lib/council/actions";

type Labels = {
  lede: string;
  titleLabel: string;
  contentLabel: string;
  approve: string;
  reject: string;
  working: string;
  inReview: string;
  error: string;
  invalid: string;
  edit: string;
};

/**
 * Step 6: the user's decision. One screen, one action: approve or reject — no confirmation
 * dialog (rejecting deletes nothing). Only approval creates knowledge. The decision's title is the
 * result's headline, so its text is edited in a fold rather than repeated in full; what is approved
 * is always exactly what the two fields hold.
 */
export function DecisionPanel({ sessionId, initialTitle, initialContent, batchHref, labels: L }: {
  sessionId: string;
  initialTitle: string;
  initialContent: string;
  batchHref: string | null;
  labels: Labels;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [content, setContent] = useState(initialContent);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (kind: "approve" | "reject") =>
    start(async () => {
      setError(null);
      const r = kind === "approve" ? await approveDecisionAction({ sessionId, title, content }) : await rejectDecisionAction({ sessionId });
      if (r.status === "invalid") setError(L.invalid);
      else if (r.status !== "approved" && r.status !== "rejected") setError(L.error);
    });

  return (
    <form
      className="cr-decide"
      onSubmit={(e) => {
        e.preventDefault();
        run("approve");
      }}
      // The fields live in a fold: a required field left empty opens it, so the browser can show
      // and focus the message instead of silently refusing to submit.
      onInvalidCapture={(e) => {
        const fold = e.currentTarget.querySelector<HTMLDetailsElement>("details.cr-decide-edit");
        if (fold) fold.open = true;
      }}
    >
      <p className="field-hint">{L.lede}</p>
      <details className="fold cr-decide-edit" open={Boolean(error)}>
        <summary>{L.edit}</summary>
        <TextField id="cr-d-title" label={L.titleLabel} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} required dir="auto" />
        <TextArea id="cr-d-content" label={L.contentLabel} value={content} onChange={(e) => setContent(e.target.value)} maxLength={20000} rows={7} required dir="auto" />
      </details>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="cr-decide-actions">
        <Button type="submit" variant="solid" disabled={pending} aria-busy={pending}>
          {pending ? L.working : L.approve}
        </Button>
        <Button type="button" variant="line" disabled={pending} onClick={() => run("reject")}>
          {L.reject}
        </Button>
      </div>
      {batchHref && (
        <p className="field-hint">
          <Link href={batchHref}>{L.inReview}</Link>
        </p>
      )}
    </form>
  );
}
