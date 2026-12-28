"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { DateField } from "@/components/ui/DateField";
import { TextArea } from "@/components/ui/Field";
import { answerAction, setAsideAction, type ActionResult } from "@/lib/gaps/actions";
import { needsDate, TEXT_MAX, type Answer, type Choice } from "@/lib/gaps/answer";
import type { QuestionView } from "@/lib/gaps/view";
import type { Locale } from "@/lib/i18n/config";
import type { GapLabels } from "./Desk";

/** A ready answer: its words go into the field, where they can be changed. */
type Option = { key: string; words: string; answer: { choice: Choice } | { target: string } };
const SUGGESTED_TARGETS = 3;

/**
 * One question and its answer. A suggested answer fills the field: sent as it is, it is that choice;
 * once edited, it is the owner's own text. Why it is asked and what is recorded wait behind one control.
 */
export function QuestionCard({ q, position, locale, labels: L, onDone }: { q: QuestionView; position: string | null; locale: Locale; labels: GapLabels; onDone: (text: string) => void }) {
  const options: Option[] = [
    ...q.choices.map((c) => ({ key: c, words: L.choices[c], answer: { choice: c } })),
    ...q.targets.filter((t) => t.near).slice(0, SUGGESTED_TARGETS).map((t) => ({ key: t.id, words: L.target.replace("{title}", t.title), answer: { target: t.id } })),
  ];
  const others = q.targets.filter((t) => !options.some((o) => o.key === t.id));
  const [premise, setPremise] = useState(false);
  const [text, setText] = useState("");
  const [date, setDate] = useState("");
  const [target, setTarget] = useState(others[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const picked = premise ? undefined : options.find((o) => o.words === text.trim());
  const dated = picked && "choice" in picked.answer && needsDate(picked.answer.choice) ? picked.answer.choice : null;

  async function run(act: () => Promise<ActionResult>, done: string) {
    setBusy(true);
    setError("");
    try {
      const r = await act();
      if (r.ok) onDone(done);
      else setError(L.errors[r.error]);
    } catch {
      setError(L.errors.network);
    } finally {
      setBusy(false);
    }
  }
  const send = (answer: Answer) => run(() => answerAction({ fingerprint: q.fingerprint, answer }), L.pending.saved);
  function submit() {
    if (premise) return void send({ mode: "premise", text });
    if (!picked) return void send({ mode: "text", text });
    void send("target" in picked.answer ? { mode: "target", target: picked.answer.target } : { mode: "choice", choice: picked.answer.choice, ...(dated ? { date } : {}) });
  }
  const aside = (as: Parameters<typeof setAsideAction>[0]["as"], done: string) => run(() => setAsideAction({ fingerprint: q.fingerprint, as }), done);
  const turn = (on: boolean) => { setPremise(on); setText(""); setError(""); };

  return (
    <article className="paper qs-card enter" aria-labelledby="qs-q">
      {position && <p className="label qs-position">{position}</p>}
      <h2 id="qs-q" className="display qs-question" dir="auto">{q.question}</h2>

      <form className="qs-answer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {!premise && options.length > 0 && (
          <fieldset className="qs-choices" disabled={busy}>
            <legend className="label">{L.answerLabel}</legend>
            {options.map((o) => (
              <label key={o.key} className="qs-choice">
                <input type="radio" name="answer" value={o.key} checked={picked?.key === o.key} onChange={() => { setText(o.words); setError(""); }} />
                <span>{o.words}</span>
              </label>
            ))}
          </fieldset>
        )}
        <TextArea
          id="qs-text" dir="auto" rows={2} maxLength={TEXT_MAX} value={text} required={!premise}
          label={premise ? L.premiseLabel : L.textLabel} hint={premise ? L.premiseHint : L.textHint} onChange={(e) => setText(e.target.value)}
        />
        {dated && <DateField id="qs-date" locale={locale} label={dated === "done" ? L.dateDone : L.datePostponed} value={date} required onChange={(e) => setDate(e.target.value)} />}
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="qs-actions">
          <Button type="submit" variant="solid" disabled={busy}>{busy ? L.working : premise ? L.premiseSubmit : L.submit}</Button>
          {premise ? (
            <Button variant="quiet" disabled={busy} onClick={() => turn(false)}>{L.cancel}</Button>
          ) : (
            <>
              <Button variant="quiet" disabled={busy} onClick={() => aside("dismissed", L.dismissed)}>{L.dismiss}</Button>
              <details className="qs-menu">
                <summary className="btn btn-quiet">{L.laterLabel}</summary>
                <div>
                  {(["week", "month", "quarter"] as const).map((w) => (
                    <Button key={w} variant="quiet" disabled={busy} onClick={() => aside(w, `${L.laterLabel}: ${L.later[w]}`)}>{L.later[w]}</Button>
                  ))}
                </div>
              </details>
            </>
          )}
        </div>
      </form>

      <details className="fold qs-about">
        <summary>{L.aboutLabel}</summary>
        <dl className="qs-reasons">
          <div>
            <dt className="label">{L.whyLabel}</dt>
            <dd>{q.why} {q.affects}</dd>
          </div>
          <div>
            <dt className="label">{L.helpsLabel}</dt>
            <dd>{q.helps}</dd>
          </div>
          {q.basis.length > 0 && (
            <div>
              <dt className="label">{L.knownLabel}</dt>
              {q.basis.map((b) => (
                <dd key={b.memoryId} className="qs-known">
                  <Link href={`/${locale}/memories/${b.memoryId}`} dir="auto">{b.title}</Link>
                  {b.excerpt && <span className="qs-excerpt" dir="auto">{b.excerpt}</span>}
                  <span className="field-hint">{b.recorded}</span>
                </dd>
              ))}
            </div>
          )}
        </dl>
        {others.length > 0 && !premise && (
          <div className="qs-target">
            <div className="field">
              <label className="label" htmlFor="qs-target">{L.targetLabel}</label>
              <select id="qs-target" className="field-control" value={target} onChange={(e) => setTarget(e.target.value)}>
                {others.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
              </select>
            </div>
            <Button variant="line" disabled={busy} onClick={() => void send({ mode: "target", target })}>{L.targetUse}</Button>
          </div>
        )}
        {q.hasItem && !premise && (
          <div className="qs-actions">
            <Button variant="quiet" disabled={busy} onClick={() => turn(true)}>{L.premise}</Button>
            <Button variant="quiet" disabled={busy} onClick={() => aside("not_important", L.history.status.not_important)}>{L.mute}</Button>
          </div>
        )}
      </details>
    </article>
  );
}
