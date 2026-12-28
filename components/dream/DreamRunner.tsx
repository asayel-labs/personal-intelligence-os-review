"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { advanceDreamAction } from "@/lib/dream/actions";

export type RunnerStep = { name: string; state: "done" | "skipped" | "failed" | "active" | "pending" };

type Labels = {
  progress: { label: string; done: string; skipped: string; failed: string; active: string; running: string; pending: string; announce: string };
  runner: { continue: string; running: string; busy: string; error: string; finished: string };
  budget: { label: string; calls: string; tokens: string };
};

const MAX_AUTO_RUNS = 9; // six steps, plus a few "busy" retries
const BUSY_RETRY_MS = 5000;

/**
 * Drives a Dream one bounded step per request. The server persists every step, so leaving or
 * refreshing the page loses nothing: "Continue" resumes from what is stored. Progress is announced
 * through a polite live region; nothing animates under reduced motion (see dream.css).
 */
export function DreamRunner(props: {
  runId: string;
  locale: string;
  autoStart: boolean;
  running: boolean;
  steps: RunnerStep[];
  calls: number;
  maxCalls: number;
  tokens: number;
  labels: Labels;
  /** The run's scene (server-rendered); it "breathes" only while a real step is in flight. */
  scene?: ReactNode;
}) {
  const { runId, locale, running, steps, labels: L } = props;
  const [pending, start] = useTransition();
  const [auto, setAuto] = useState(props.autoStart && running);
  const [message, setMessage] = useState<string | null>(null);
  const runs = useRef(0);
  const inFlight = useRef(false);
  const active = steps.findIndex((s) => s.state === "active");

  function advance() {
    if (inFlight.current) return;
    inFlight.current = true;
    runs.current += 1;
    start(async () => {
      const r = await advanceDreamAction({ runId, locale });
      inFlight.current = false;
      if (r.status === "ok") return setMessage(r.next === null ? L.runner.finished : null);
      if (r.status === "busy") return setMessage(L.runner.busy);
      setAuto(false);
      setMessage(r.status === "finished" ? L.runner.finished : r.status === "not_found" || r.status === "invalid" || r.status === "error" ? L.runner.error : null);
    });
  }

  // The ?go=1 hand-off from "Start" is consumed once, so a reload does not restart the loop.
  useEffect(() => {
    if (!props.autoStart) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("go");
    window.history.replaceState(window.history.state, "", url);
  }, [props.autoStart]);

  useEffect(() => {
    if (!auto || pending) return;
    if (!running || runs.current >= MAX_AUTO_RUNS) {
      setAuto(false);
      return;
    }
    const timer = setTimeout(advance, message === L.runner.busy ? BUSY_RETRY_MS : 0);
    return () => clearTimeout(timer);
    // advance is stable for our purposes; re-run when the server state changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, pending, running, active, message]);

  const announce =
    pending && active >= 0 ? `${L.runner.running} ${fill(L.progress.announce, { n: active + 1, name: steps[active].name })}` : (message ?? "");
  const num = new Intl.NumberFormat("en-GB");

  return (
    <section className="dr-runner" aria-label={L.progress.label}>
      {props.scene && (
        <div className="dr-stage" data-busy={pending ? "1" : undefined}>
          {props.scene}
        </div>
      )}
      <ol className="dr-progress">
        {steps.map((s, i) => {
          const state = pending && s.state === "active" ? "running" : s.state;
          return (
            <li key={s.name} data-state={state} aria-current={s.state === "active" ? "step" : undefined}>
              <span className="index latin" aria-hidden="true">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span className="dr-progress-name">{s.name}</span>
              <span className="dr-progress-state label">{L.progress[state]}</span>
            </li>
          );
        })}
      </ol>
      <div className="dr-runner-bar">
        <p className="dr-budget">
          <span className="label">{L.budget.label}</span>{" "}
          <span>
            {L.budget.calls} <span className="latin">{props.calls} / {props.maxCalls}</span>
          </span>
          <span aria-hidden="true"> · </span>
          <span>
            {L.budget.tokens} <span className="latin">{num.format(props.tokens)}</span>
          </span>
        </p>
        {running && (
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
            {pending || auto ? L.runner.running : L.runner.continue}
          </Button>
        )}
      </div>
      <p className="dr-live" role="status" aria-live="polite">
        {announce}
      </p>
    </section>
  );
}

function fill(s: string, vars: Record<string, string | number>) {
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}
