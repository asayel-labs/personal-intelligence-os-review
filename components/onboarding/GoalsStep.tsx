"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { createGoalsAction } from "@/lib/onboarding/actions";
import { GOAL_LIMITS, validateGoals, type GoalErrors, type GoalLinkDraft, type GoalRowDraft, type RowKind } from "@/lib/onboarding/goals";
import type { Locale } from "@/lib/i18n/config";
import { StepControls } from "./StepControls";
import type { OnboardingLabels } from "./types";

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Step 2: goals and projects as light repeatable rows (title + one line), plus optional
 * "project advances goal" links with a reason the user types. User-authored, so saved directly
 * as memories (no review). A partial failure keeps what was saved: saved rows carry their memory
 * id and created links are dropped from the form, so a retry never creates anything twice.
 */
export function GoalsStep({ locale, labels: O, alreadyDone }: { locale: Locale; labels: OnboardingLabels; alreadyDone: boolean }) {
  const G = O.goals;
  const E = G.errors;
  const seq = useRef(2);
  const [rows, setRows] = useState<GoalRowDraft[]>([
    { key: "r1", kind: "goal", title: "", line: "" },
    { key: "r2", kind: "project", title: "", line: "" },
  ]);
  const [links, setLinks] = useState<GoalLinkDraft[]>([]);
  const [errors, setErrors] = useState<GoalErrors>({});
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();

  const nextKey = (p: string) => `${p}${++seq.current}`;
  const setRow = (key: string, patch: Partial<GoalRowDraft>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const setLink = (key: string, patch: Partial<GoalLinkDraft>) => setLinks((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const addRow = (kind: RowKind) => setRows((rs) => (rs.length >= GOAL_LIMITS.rows ? rs : [...rs, { key: nextKey("r"), kind, title: "", line: "" }]));
  const removeRow = (key: string) => {
    setRows((rs) => rs.filter((r) => r.key !== key));
    setLinks((ls) => ls.map((l) => ({ ...l, project: l.project === key ? "" : l.project, goal: l.goal === key ? "" : l.goal })));
  };
  const addLink = () => setLinks((ls) => (ls.length >= GOAL_LIMITS.links ? ls : [...ls, { key: nextKey("l"), project: "", goal: "", reason: "" }]));
  const removeLink = (key: string) => setLinks((ls) => ls.filter((l) => l.key !== key));

  const titled = (kind: RowKind) => rows.filter((r) => r.kind === kind && r.title.trim());
  const canLink = titled("goal").length > 0 && titled("project").length > 0;
  const err = (k: string) => (errors[k] ? E[errors[k]] : undefined);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setMessage("");
    const v = validateGoals(rows, links);
    if (!v.ok) {
      setErrors(v.errors);
      setMessage(v.errors.form ? E[v.errors.form] : E.invalid);
      return;
    }
    setErrors({});
    start(async () => {
      try {
        const r = await createGoalsAction({ lang: locale, rows: v.data.rows, links: v.data.links });
        if (r.ok) return; // the step is completed server-side and the page moves on
        setRows((rs) => rs.map((row) => (r.created[row.key] ? { ...row, memoryId: r.created[row.key] } : row)));
        setLinks((ls) => ls.filter((l) => !r.linkedKeys.includes(l.key)));
        setMessage(r.error === "links" ? E.links : r.error === "invalid" ? E.invalid : E.failed);
      } catch {
        setMessage(E.network);
      }
    });
  }

  const kindIndex = (row: GoalRowDraft) => rows.filter((r) => r.kind === row.kind).findIndex((r) => r.key === row.key) + 1;

  return (
    <div className="onb-body">
      <form className="onb-form" onSubmit={submit} noValidate aria-busy={pending}>
        <fieldset className="onb-rows">
          <legend className="sr-only">{G.rowsLabel}</legend>
          <ol className="onb-row-list">
            {rows.map((row) => {
              const saved = Boolean(row.memoryId);
              const id = `onb-row-${row.key}`;
              return (
                <li
                  key={row.key}
                  className="onb-row"
                  data-kind={row.kind}
                  data-saved={saved ? "1" : undefined}
                  role="group"
                  aria-label={`${G.kinds[row.kind]} ${pad(kindIndex(row))}`}
                >
                  <div className="onb-row-head">
                    <span className="index latin" aria-hidden="true">
                      {pad(kindIndex(row))}
                    </span>
                    <div className="field onb-row-kind">
                      <label className="sr-only" htmlFor={`${id}-kind`}>
                        {G.kindLabel}
                      </label>
                      <select
                        id={`${id}-kind`}
                        className="field-control"
                        value={row.kind}
                        disabled={saved || pending}
                        onChange={(e) => setRow(row.key, { kind: e.target.value as RowKind })}
                      >
                        <option value="goal">{G.kinds.goal}</option>
                        <option value="project">{G.kinds.project}</option>
                      </select>
                    </div>
                    {saved ? (
                      <span className="label onb-saved">{G.saved}</span>
                    ) : (
                      <Button variant="quiet" className="onb-remove" onClick={() => removeRow(row.key)}
                        disabled={pending}
                        aria-label={`${G.remove}: ${row.title.trim() || `${G.kinds[row.kind]} ${pad(kindIndex(row))}`}`}
                      >
                        {G.remove}
                      </Button>
                    )}
                  </div>
                  <TextField
                    id={`${id}-title`}
                    label={G.titleLabel}
                    placeholder={G.titlePlaceholder[row.kind]}
                    value={row.title}
                    maxLength={GOAL_LIMITS.title}
                    readOnly={saved}
                    disabled={pending}
                    error={err(`row:${row.key}:title`)}
                    onChange={(e) => setRow(row.key, { title: e.target.value })}
                    dir="auto"
                    autoComplete="off"
                  />
                  <TextField
                    id={`${id}-line`}
                    label={G.lineLabel}
                    placeholder={G.linePlaceholder[row.kind]}
                    value={row.line}
                    maxLength={GOAL_LIMITS.line}
                    readOnly={saved}
                    disabled={pending}
                    error={err(`row:${row.key}:line`)}
                    onChange={(e) => setRow(row.key, { line: e.target.value })}
                    dir="auto"
                    autoComplete="off"
                  />
                </li>
              );
            })}
          </ol>
          <div className="onb-add">
            <Button id="onb-add-goal" variant="line" onClick={() => addRow("goal")} disabled={pending || rows.length >= GOAL_LIMITS.rows}>
              {G.addGoal}
            </Button>
            <Button id="onb-add-project" variant="line" onClick={() => addRow("project")} disabled={pending || rows.length >= GOAL_LIMITS.rows}>
              {G.addProject}
            </Button>
          </div>
        </fieldset>

        <fieldset className="onb-links" aria-describedby="onb-links-lede">
          <legend className="label">{G.links.label}</legend>
          <p id="onb-links-lede" className="field-hint">
            {canLink ? G.links.lede : G.links.needBoth}
          </p>
          {links.length > 0 && (
            <ol className="onb-link-list">
              {links.map((l, i) => {
                const id = `onb-link-${l.key}`;
                return (
                  <li key={l.key} className="onb-link" role="group" aria-label={`${G.links.relation} ${pad(i + 1)}`}>
                    <div className="onb-link-ends">
                      <div className="field">
                        <label className="label" htmlFor={`${id}-project`}>
                          {G.links.project}
                        </label>
                        <select
                          id={`${id}-project`}
                          className="field-control"
                          value={l.project}
                          disabled={pending}
                          aria-invalid={err(`link:${l.key}:project`) ? true : undefined}
                          onChange={(e) => setLink(l.key, { project: e.target.value })}
                        >
                          <option value="">{G.links.choose}</option>
                          {titled("project").map((r) => (
                            <option key={r.key} value={r.key}>
                              {r.title.trim()}
                            </option>
                          ))}
                        </select>
                      </div>
                      <span className="label onb-link-rel" aria-hidden="true">
                        {G.links.relation}
                      </span>
                      <div className="field">
                        <label className="label" htmlFor={`${id}-goal`}>
                          {G.links.goal}
                        </label>
                        <select
                          id={`${id}-goal`}
                          className="field-control"
                          value={l.goal}
                          disabled={pending}
                          aria-invalid={err(`link:${l.key}:goal`) ? true : undefined}
                          onChange={(e) => setLink(l.key, { goal: e.target.value })}
                        >
                          <option value="">{G.links.choose}</option>
                          {titled("goal").map((r) => (
                            <option key={r.key} value={r.key}>
                              {r.title.trim()}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {(err(`link:${l.key}:project`) || err(`link:${l.key}:goal`)) && (
                      <p className="field-error" role="alert">
                        {err(`link:${l.key}:project`) ?? err(`link:${l.key}:goal`)}
                      </p>
                    )}
                    <TextField
                      id={`${id}-reason`}
                      label={G.links.reason}
                      placeholder={G.links.reasonPlaceholder}
                      value={l.reason}
                      maxLength={GOAL_LIMITS.reason}
                      disabled={pending}
                      error={err(`link:${l.key}:reason`)}
                      onChange={(e) => setLink(l.key, { reason: e.target.value })}
                      dir="auto"
                      autoComplete="off"
                    />
                    <Button variant="quiet" className="onb-remove" onClick={() => removeLink(l.key)} disabled={pending}>
                      {G.links.remove}
                    </Button>
                  </li>
                );
              })}
            </ol>
          )}
          <div className="onb-add">
            <Button id="onb-add-link" variant="line" onClick={addLink} disabled={pending || !canLink || links.length >= GOAL_LIMITS.links}>
              {G.links.add}
            </Button>
          </div>
        </fieldset>

        <div className="onb-form-actions">
          <Button id="onb-goals-submit" type="submit" variant="solid" disabled={pending}>
            {pending ? G.working : G.submit}
          </Button>
        </div>
        <p className="field-error onb-form-message" role="alert">
          {message}
        </p>
      </form>

      <StepControls step="goals" locale={locale} labels={O} showContinue={alreadyDone} />
    </div>
  );
}
