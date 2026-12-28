"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { backfillAction, resetDemoAction } from "@/lib/maintenance/actions";

export type MaintenanceLabels = {
  indexTitle: string;
  indexText: string;
  pending: string;
  allIndexed: string;
  indexNow: string;
  indexing: string;
  indexDone: string;
  indexErrors: Record<"unavailable" | "rate_limited" | "failed", string>;
  demoTitle: string;
  demoText: string;
  reset: string;
  resetConfirm: string;
  resetCancel: string;
  resetting: string;
  resetDone: string;
  resetErrors: Record<"not_demo" | "too_soon" | "failed" | "validation", string>;
  storageNote: string;
};

const fill = (s: string, n: number) => s.replace("{n}", new Intl.NumberFormat().format(n));

export function MaintenanceControls({ labels: L, pending, isDemo, canIndex }: { labels: MaintenanceLabels; pending: number; isDemo: boolean; canIndex: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [left, setLeft] = useState(pending);
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState(false);

  function index() {
    start(async () => {
      setMessage(L.indexing);
      // Bounded: each call indexes a fixed number of items; stop after 20 rounds or on any error.
      for (let i = 0; i < 20; i++) {
        const r = await backfillAction();
        if (!r.ok) return setMessage(L.indexErrors[r.error]);
        const remaining = r.remaining.versions + r.remaining.chunks;
        setLeft(remaining);
        if (remaining === 0 || r.indexed === 0) break;
      }
      setMessage(L.indexDone);
      router.refresh();
    });
  }

  function reset() {
    start(async () => {
      setMessage(L.resetting);
      const r = await resetDemoAction({ confirm: "reset" });
      setConfirming(false);
      if (!r.ok) return setMessage(L.resetErrors[r.error]);
      setMessage(r.storageRemoved ? L.resetDone : `${L.resetDone} ${L.storageNote}`);
      router.refresh();
    });
  }

  return (
    <div className="settings-body">
      {/* Free Mode: no count or button that cannot act; one line says why. */}
      {!canIndex ? (
        <p className="field-hint">{L.indexErrors.unavailable}</p>
      ) : (
        <>
          <p>{left > 0 ? fill(L.pending, left) : L.allIndexed}</p>
          <details className="fold">
            <summary>{L.indexTitle}</summary>
            <p>{L.indexText}</p>
          </details>
        </>
      )}
      {left > 0 && canIndex && (
        <div className="settings-actions">
          <Button variant="line" onClick={index} disabled={busy} aria-busy={busy || undefined}>
            {busy ? L.indexing : L.indexNow}
          </Button>
        </div>
      )}

      {isDemo && (
        <>
          <h3 className="label">{L.demoTitle}</h3>
          <p>{L.demoText}</p>
          <div className="settings-actions">
            {confirming ? (
              <>
                <Button variant="solid" onClick={reset} disabled={busy} aria-busy={busy || undefined}>
                  {busy ? L.resetting : L.resetConfirm}
                </Button>
                <Button variant="quiet" onClick={() => setConfirming(false)} disabled={busy}>
                  {L.resetCancel}
                </Button>
              </>
            ) : (
              <Button variant="line" onClick={() => setConfirming(true)} disabled={busy}>
                {L.reset}
              </Button>
            )}
          </div>
        </>
      )}
      <p className="field-hint" role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );
}
