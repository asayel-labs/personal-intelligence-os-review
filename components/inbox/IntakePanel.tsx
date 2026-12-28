"use client";

import Link from "next/link";
import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { SectionHead } from "@/components/ui/State";
import { intakeAction } from "@/lib/ingest/actions";
import type { ExtractResult } from "@/lib/ingest/extract";
import { fileTypeOf } from "@/lib/ingest/file";
import { INGEST_LIMITS } from "@/lib/ingest/limits";
import type { Locale } from "@/lib/i18n/config";
import { fmt, type InboxLabels } from "./format";
import { PipelineProgress, usePipeline, type PipelineOutcome } from "./Pipeline";

/**
 * Paste or upload → the three pipeline steps run in order, each a short server action, with
 * progress announced politely. Storing needs no approval; extraction only proposes.
 *
 * Onboarding (step 3) reuses this panel: `extract` records the batch for its single review screen,
 * `onDone` reports each finished run, and `showReviewLink={false}` hides the per-batch review link
 * (review happens on the next step).
 */
export function IntakePanel({
  locale,
  labels: L,
  ai,
  extract,
  onDone,
  showReviewLink = true,
  index = "01",
}: {
  locale: Locale;
  labels: InboxLabels;
  ai: boolean;
  extract?: (sourceId: string) => Promise<ExtractResult>;
  onDone?: (outcome: PipelineOutcome) => void;
  showReviewLink?: boolean;
  index?: string;
}) {
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileHintId = useId();
  const pipe = usePipeline({ labels: L, locale, ai, extract });
  const { steps, running, batchId } = pipe;
  const E = L.errors;
  const S = L.steps;

  const clearFile = () => {
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  async function run(e: FormEvent) {
    e.preventDefault();
    if (running) return;
    setError(null);
    if (file && text.trim()) return setError(L.intake.fileAndText);
    if (!file && !text.trim()) return setError(E.empty);
    if (file) {
      // Early, friendly checks; the server re-validates everything (size, extension, content).
      if (file.size > INGEST_LIMITS.fileBytes) return setError(E.too_large);
      if (!fileTypeOf(file.name)) return setError(E.unsupported_type);
    } else if (text.length > INGEST_LIMITS.pasteChars) {
      return setError(E.too_long);
    }

    const fd = new FormData();
    if (file) fd.set("file", file);
    else fd.set("text", text);
    if (title.trim()) fd.set("title", title.trim());
    const outcome = await pipe.run(
      () => intakeAction(fd),
      () => {
        setText("");
        setTitle("");
        clearFile();
      },
    );
    onDone?.(outcome);
  }

  const fileMb = Math.round(INGEST_LIMITS.fileBytes / 1024 / 1024);

  return (
    <section className="ibx-intake paper" aria-labelledby="ibx-intake-h">
      <SectionHead id="ibx-intake-h" index={index} label={L.intake.label} />
      <form className="ibx-intake-form" onSubmit={run} noValidate>
        <TextArea
          id="ibx-text"
          name="text"
          label={L.intake.pasteLabel}
          placeholder={L.intake.pastePlaceholder}
          hint={fmt(L.intake.pasteHint, { n: INGEST_LIMITS.pasteChars }, locale)}
          rows={7}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={running || Boolean(file)}
          maxLength={INGEST_LIMITS.pasteChars}
        />
        <p className="ibx-or label" aria-hidden="true">
          {L.intake.or}
        </p>
        <div className="ibx-file">
          <label className="ibx-drop" data-disabled={running || Boolean(text.trim()) || undefined}>
            <Icon name="upload" />
            <span>
              <span className="ibx-drop-label">{L.intake.fileLabel}</span>
              <span id={fileHintId} className="field-hint">
                {fmt(L.intake.fileHint, { n: fileMb }, locale)}
              </span>
            </span>
            <input
              ref={fileRef}
              type="file"
              name="file"
              accept=".txt,.md,.pdf,text/plain,text/markdown,application/pdf"
              className="sr-only"
              aria-describedby={fileHintId}
              disabled={running || Boolean(text.trim())}
              onChange={(e) => {
                // Tell the user at once, before any upload, when a file is over the limit.
                const picked = e.target.files?.[0] ?? null;
                if (picked && picked.size > INGEST_LIMITS.fileBytes) {
                  e.target.value = "";
                  setFile(null);
                  return setError(E.too_large);
                }
                setError(null);
                setFile(picked);
              }}
            />
          </label>
          {file && (
            <p className="ibx-chosen">
              <span className="label">{L.intake.fileChosen}</span> <bdi>{file.name}</bdi>
              <Button variant="quiet" onClick={clearFile} disabled={running}>
                {L.intake.clearFile}
              </Button>
            </p>
          )}
        </div>
        <TextField
          id="ibx-title"
          name="title"
          label={L.intake.titleLabel}
          hint={L.intake.titleHint}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={INGEST_LIMITS.titleChars}
          disabled={running}
          autoComplete="off"
        />
        <div className="ibx-submit">
          <Button type="submit" variant="solid" disabled={running} aria-describedby="ibx-stored-note">
            {running ? L.intake.working : L.intake.submit}
          </Button>
          <p id="ibx-stored-note" className="field-hint">
            {L.intake.storedNote}
          </p>
        </div>
        <p className="field-error" role="alert">
          {error ?? ""}
        </p>
      </form>

      {steps && (
        <PipelineProgress steps={steps} running={running} labels={L}>
          {showReviewLink && batchId && (
            <Link href={`/${locale}/inbox?batch=${batchId}`} className="btn btn-solid">
              <Icon name="arrow" flip />
              {S.review}
            </Link>
          )}
          {!ai && steps[2].state === "skipped" && steps[0].state === "done" && (
            <Link href={`/${locale}/memories/new`} className="btn btn-line">
              {L.ai.createManually}
            </Link>
          )}
        </PipelineProgress>
      )}
    </section>
  );
}
