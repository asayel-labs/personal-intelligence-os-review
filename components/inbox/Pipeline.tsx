"use client";

import { useState, type ReactNode } from "react";
import { embedAction, extractAction } from "@/lib/ingest/actions";
import type { ExtractResult } from "@/lib/ingest/extract";
import type { IntakeResult } from "@/lib/ingest/service";
import type { Locale } from "@/lib/i18n/config";
import { fmt, type InboxLabels } from "./format";

export type StepKey = "store" | "embed" | "extract";
export type StepState = "pending" | "active" | "done" | "failed" | "skipped";
export type PipelineStep = { key: StepKey; state: StepState; notes: string[] };
export type PipelineOutcome = { stored: boolean; batchId: string | null; proposals: number };

const initialSteps = (): PipelineStep[] => [
  { key: "store", state: "pending", notes: [] },
  { key: "embed", state: "pending", notes: [] },
  { key: "extract", state: "pending", notes: [] },
];

/**
 * The Inbox pipeline as the client runs it: intake → embed → extract, each a short server
 * action, with per-step state for an aria-live progress list. Storing needs no approval;
 * extraction only proposes. Shared by the Inbox intake and onboarding (steps 1 and 3); `extract`
 * lets onboarding record the resulting review batch.
 */
export function usePipeline({
  labels: L,
  locale,
  ai,
  extract = extractAction,
}: {
  labels: InboxLabels;
  locale: Locale;
  ai: boolean;
  extract?: (sourceId: string) => Promise<ExtractResult>;
}) {
  const [steps, setSteps] = useState<PipelineStep[] | null>(null);
  const [running, setRunning] = useState(false);
  const [batchId, setBatchId] = useState<string | null>(null);
  const E = L.errors;
  const S = L.steps;

  const update = (key: StepKey, state: StepState, ...notes: string[]) =>
    setSteps((prev) => (prev ?? initialSteps()).map((s) => (s.key === key ? { ...s, state, notes: [...s.notes, ...notes] } : s)));

  async function run(intake: () => Promise<IntakeResult>, onStored?: () => void): Promise<PipelineOutcome> {
    const outcome: PipelineOutcome = { stored: false, batchId: null, proposals: 0 };
    setRunning(true);
    setBatchId(null);
    setSteps(initialSteps());
    try {
      update("store", "active");
      const stored = await intake();
      if (!stored.ok) {
        update("store", "failed", E[stored.error]);
        update("embed", "skipped");
        update("extract", "skipped");
        return outcome;
      }
      outcome.stored = true;
      update("store", "done", stored.duplicate ? S.duplicate : fmt(S.stored, { n: stored.chunks }, locale));
      onStored?.();

      update("embed", "active");
      const emb = await embedAction(stored.sourceId);
      if (emb.error && emb.error !== "not_found") {
        const msg = emb.error === "unavailable" ? E.embedUnavailable : emb.error === "rate_limited" ? E.embedRateLimited : E.embedFailed;
        update("embed", "failed", fmt(S.embedded, { n: emb.embedded, m: emb.total }, locale), msg);
      } else {
        update("embed", "done", fmt(S.embedded, { n: emb.embedded, m: emb.total }, locale));
      }

      if (!ai) {
        update("extract", "skipped", L.ai.unavailable);
        return outcome;
      }
      update("extract", "active");
      const ex = await extract(stored.sourceId);
      if (ex.ok) {
        const notes = [ex.proposals > 0 ? fmt(S.extracted, { n: ex.proposals }, locale) : S.noneFound];
        const dropped = ex.dropped.noQuote + ex.dropped.linksNoQuote;
        if (dropped > 0) notes.push(fmt(S.dropped, { n: dropped }, locale));
        for (const d of ex.droppedItems) notes.push(`${S.droppedItem[d.reason]}: ${d.title}`);
        if (ex.totalChunks > ex.analysedChunks) notes.push(fmt(S.partial, { n: ex.analysedChunks, m: ex.totalChunks }, locale));
        update("extract", "done", ...notes);
        outcome.proposals = ex.proposals;
        if (ex.proposals > 0) {
          outcome.batchId = ex.batchId;
          setBatchId(ex.batchId);
        }
      } else if (ex.error === "already_extracted") {
        update("extract", "done", E.alreadyExtracted);
        if (ex.batchId) {
          outcome.batchId = ex.batchId;
          setBatchId(ex.batchId);
        }
      } else if (ex.error === "unavailable") {
        update("extract", "skipped", L.ai.unavailable);
      } else {
        update("extract", "failed", ex.error === "rate_limited" ? E.extractRateLimited : E.extractFailed);
      }
    } catch {
      // Network loss or a server crash between steps: earlier steps' results are kept server-side.
      setSteps((prev) => (prev ?? initialSteps()).map((s) => (s.state === "active" ? { ...s, state: "failed", notes: [...s.notes, E.network] } : s)));
    } finally {
      setRunning(false);
    }
    return outcome;
  }

  return { steps, running, batchId, run };
}

/** The progress list (polite live region). `children` holds follow-up actions. */
export function PipelineProgress({
  steps,
  running,
  labels: L,
  children,
}: {
  steps: PipelineStep[];
  running: boolean;
  labels: InboxLabels;
  children?: ReactNode;
}) {
  const S = L.steps;
  return (
    <div className="ibx-progress" aria-live="polite" aria-busy={running}>
      <h3 className="label">{S.label}</h3>
      <ol className="ibx-steps">
        {steps.map((s, i) => (
          <li key={s.key} className="ibx-step" data-state={s.state}>
            <span className="index latin" aria-hidden="true">
              {String(i + 1).padStart(2, "0")}
            </span>
            <span className="ibx-step-name">{S[s.key]}</span>
            <span className="ibx-step-state label">{S[s.state]}</span>
            {s.notes.map((n, j) => (
              <span key={j} className="ibx-step-note">
                {n}
              </span>
            ))}
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}
