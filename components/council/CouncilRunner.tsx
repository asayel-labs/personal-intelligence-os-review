"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { runStepAction } from "@/lib/council/actions";
import type { HaltReason, NextAction, StepProgress } from "@/lib/council/plan";

type Labels = {
  progress: { label: string; done: string; active: string; running: string; pending: string; halted: string; announce: string };
  run: { start: string; continue: string; running: string; busy: string; aiMissing: string; rateLimited: string; error: string };
  halted: Record<HaltReason, string>;
};

const RUNNABLE: NextAction["kind"][] = ["frame", "assess", "review", "map", "synthesize", "propose", "finalize"];
const NEEDS_MODEL: NextAction["kind"][] = ["assess", "review", "map", "synthesize"];
const MAX_AUTO_RUNS = 10; // a full protocol needs at most 7 step requests
const BUSY_RETRY_MS = 5000;

/**
 * Drives the protocol one bounded step per request. The server persists each step, so leaving
 * or refreshing the page loses nothing: "Continue" resumes from what is stored. Progress is
 * announced through a polite live region.
 */
export function CouncilRunner(props: {
  sessionId: string;
  locale: string;
  autoStart: boolean;
  next: NextAction["kind"];
  halted: HaltReason | null;
  aiConfigured: boolean;
  steps: StepProgress[];
  stepNames: string[];
  labels: Labels;
  /** Lets the room light the seats that are working while a step request is in flight. */
  onPendingChange?: (pending: boolean) => void;
}) {
  const { sessionId, locale, next, halted, aiConfigured, steps, stepNames, labels: L } = props;
  const [pending, start] = useTransition();
  const [auto, setAuto] = useState(props.autoStart);
  const [message, setMessage] = useState<string | null>(null);
  const runs = useRef(0);
  const inFlight = useRef(false);
  const { onPendingChange } = props;
  useEffect(() => {
    onPendingChange?.(pending);
  }, [pending, onPendingChange]);

  const blockedByAi = NEEDS_MODEL.includes(next) && !aiConfigured;
  const runnable = RUNNABLE.includes(next) && !blockedByAi;

  function advance() {
    if (inFlight.current) return;
    inFlight.current = true;
    runs.current += 1;
    start(async () => {
      const r = await runStepAction({ sessionId, locale });
      inFlight.current = false;
      if (r.status === "ok" || r.status === "done") {
        setMessage(null);
        return;
      }
      if (r.status === "busy") {
        setMessage(L.run.busy);
        return;
      }
      setAuto(false);
      if (r.status === "ai_unavailable") setMessage(L.run.aiMissing);
      else if (r.status === "rate_limited") setMessage(L.run.rateLimited);
      else if (r.status === "halted") setMessage(null);
      else setMessage(L.run.error);
    });
  }

  // The ?run=1 hand-off from session creation is consumed once, so a reload does not restart it.
  useEffect(() => {
    if (props.autoStart) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [props.autoStart]);

  // Auto-advance only after the user started (or just created) this session in this view.
  useEffect(() => {
    if (!auto || pending || !runnable) return;
    if (runs.current >= MAX_AUTO_RUNS) {
      setAuto(false);
      return;
    }
    const delay = message === L.run.busy ? BUSY_RETRY_MS : 0;
    const timer = setTimeout(advance, delay);
    return () => clearTimeout(timer);
    // advance is stable for our purposes; re-run when the server state changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, pending, runnable, next, message]);

  const active = steps.find((s) => s.state === "active" || s.state === "halted");
  const announce = pending && active ? `${L.run.running} ${fill(L.progress.announce, { n: active.step, name: stepNames[active.step - 1] })}` : (message ?? (halted ? L.halted[halted] : ""));
  const started = steps[1].done > 0;

  return (
    <section className="cr-runner" aria-label={L.progress.label}>
      <ol className="cr-progress">
        {steps.map((s) => {
          const state = pending && s.state === "active" ? "running" : s.state;
          return (
            <li key={s.step} data-state={state} aria-current={s.state === "active" ? "step" : undefined}>
              <span className="index latin" aria-hidden="true">
                {String(s.step).padStart(2, "0")}
              </span>
              <span className="cr-progress-name">{stepNames[s.step - 1]}</span>
              <span className="cr-progress-state label">
                {L.progress[state]}
                {s.total > 1 && state !== "done" && <span className="latin"> {s.done}/{s.total}</span>}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="cr-runner-bar">
        {runnable && (
          <Button
            variant="solid"
            onClick={() => {
              runs.current = 0;
              setMessage(null);
              setAuto(true);
            }}
            disabled={pending || auto}
            aria-busy={pending}
          >
            {pending || auto ? L.run.running : started ? L.run.continue : L.run.start}
          </Button>
        )}
      </div>

      {blockedByAi && <p className="cr-notice">{L.run.aiMissing}</p>}
      <p className="cr-live" role="status" aria-live="polite">
        {announce}
      </p>
    </section>
  );
}

function fill(s: string, vars: Record<string, string | number>) {
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}
