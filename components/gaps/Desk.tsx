"use client";

import { useRef, useState } from "react";
import type { Locale } from "@/lib/i18n/config";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";
import type { QuestionView } from "@/lib/gaps/view";
import { PendingAnswer, type PendingView } from "./PendingAnswer";
import { QuestionCard } from "./QuestionCard";

export type GapLabels = DictionaryShape["gaps"];

/** The question and the answers waiting for approval. Holds the one status line, which outlives both. */
export function Desk({ question, position, pending, locale, labels: L }: { question: QuestionView | null; position: string | null; pending: PendingView[]; locale: Locale; labels: GapLabels }) {
  const [notice, setNotice] = useState("");
  const top = useRef<HTMLDivElement>(null);
  // The card or the proposal that had focus is gone after an action: focus moves to the status line.
  const say = (text: string) => {
    setNotice(text);
    top.current?.focus();
  };
  return (
    <>
      <div ref={top} tabIndex={-1} className="qs-notice" role="status" aria-live="polite">
        {notice}
      </div>
      {pending.length > 0 && (
        <section className="qs-pending" aria-labelledby="qs-pending-h">
          <h2 id="qs-pending-h" className="label">{L.pending.title}</h2>
          <p className="field-hint">{L.pending.note}</p>
          {pending.map((p) => (
            <PendingAnswer key={p.batchId} view={p} locale={locale} labels={L} onDone={say} />
          ))}
        </section>
      )}
      {question && <QuestionCard key={question.fingerprint} q={question} position={position} locale={locale} labels={L} onDone={say} />}
    </>
  );
}
