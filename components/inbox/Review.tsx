"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/Field";
import { DateField } from "@/components/ui/DateField";
import { Icon } from "@/components/ui/Icon";
import { approveAction, rejectAction } from "@/lib/ingest/actions";
import type { ApproveResult } from "@/lib/ingest/service";
import type { BatchView, ReviewItem } from "@/lib/ingest/queries";
import type { Locale } from "@/lib/i18n/config";
import { fmt, fmtDay, labelOf, type InboxLabels } from "./format";

/**
 * Where a batch is reviewed from. The Inbox needs none of it; a Dream batch has no source, its
 * own heading and notes, and merge proposals (labels come from the Dream dictionary).
 */
export type BatchContext = {
  heading: string;
  meta: string;
  notes: string[];
  back: { href: string; label: string };
  merge: { label: string; keep: string; folded: string };
  serendipity: string;
};

export type Draft = { kind: string; title: string; content: string; epistemic_status: string; valid_from: string; valid_to: string };

type ChangeEdit = { title: string; content: string; change_type: "update" | "correct" };

export const draftOf = (m: NonNullable<ReviewItem["memory"]>): Draft => ({
  kind: m.kind,
  title: m.title,
  content: m.content,
  epistemic_status: m.epistemic,
  valid_from: m.validFrom?.slice(0, 10) ?? "",
  valid_to: m.validTo?.slice(0, 10) ?? "",
});
export const sameDraft = (a: Draft, b: Draft) => (Object.keys(a) as (keyof Draft)[]).every((k) => a[k] === b[k]);
export const draftValid = (d: Draft) => d.title.trim() !== "" && d.content.trim() !== "" && (!d.valid_from || !d.valid_to || d.valid_to > d.valid_from);
const isPending = (i: ReviewItem) => i.status === "pending" && !i.redacted;

/**
 * Review state for one or more batches on one screen: include boxes, inline
 * edits and ONE approve / ONE reject action. Proposal ids are UUIDs, so one state covers several
 * batches. With several batches, "approve selected" runs the same per-batch approval
 * for each batch in turn behind the single action, and reports the combined counts.
 */
export function useReview(batches: readonly BatchView[], locale: Locale, L: InboxLabels) {
  const R = L.review;
  const pending = useMemo(() => batches.flatMap((b) => b.items.filter(isPending)), [batches]);
  const [unselected, setUnselected] = useState<Set<string>>(() => new Set());
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  /** Imported changes: how the owner reads each one, when it differs from what was proposed. */
  const [readings, setReadings] = useState<Record<string, "update" | "correct">>({});
  const [editing, setEditing] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");

  const isSelected = (id: string) => !unselected.has(id);
  const selected = pending.filter((i) => isSelected(i.id));
  const rest = pending.filter((i) => !isSelected(i.id));

  const toggle = (id: string) =>
    setUnselected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleEdit = (item: ReviewItem) => {
    if (item.memory && !drafts[item.id]) setDrafts((d) => ({ ...d, [item.id]: draftOf(item.memory!) }));
    setEditing((s) => {
      const n = new Set(s);
      if (n.has(item.id)) n.delete(item.id);
      else n.add(item.id);
      return n;
    });
  };
  const setField = (id: string, k: keyof Draft, v: string) => setDrafts((d) => ({ ...d, [id]: { ...d[id], [k]: v } }));

  async function approve() {
    const plans: { batchId: string; selected: string[]; edits: Record<string, Draft | ChangeEdit> }[] = [];
    for (const b of batches) {
      const sel = b.items.filter((i) => isPending(i) && isSelected(i.id));
      if (!sel.length) continue;
      const edits: Record<string, Draft | ChangeEdit> = {};
      for (const i of sel) {
        const reading = readings[i.id];
        if (i.change && reading && reading !== i.change.changeType) edits[i.id] = { title: i.change.title, content: i.change.content, change_type: reading };
        const d = drafts[i.id];
        if (!d || !i.memory || sameDraft(d, draftOf(i.memory))) continue;
        if (!draftValid(d)) return setResult(R.invalidEdit);
        edits[i.id] = d;
      }
      plans.push({ batchId: b.id, selected: sel.map((i) => i.id), edits });
    }
    setBusy(true);
    setResult("");
    try {
      const sum = { approved: 0, failed: 0, skipped: 0, waiting: 0, needsDates: 0 };
      let anyOk = false;
      let firstError: ApproveResult["error"];
      for (const p of plans) {
        const r = await approveAction(p);
        if (!r.ok) {
          firstError ??= r.error;
          sum.failed += r.failed;
          continue;
        }
        anyOk = true;
        sum.approved += r.approved;
        sum.failed += r.failed;
        sum.skipped += r.skipped;
        sum.waiting += r.waiting;
        sum.needsDates += r.needsDates ?? 0;
      }
      if (!anyOk) return setResult(firstError === "failed" ? R.result.nothingApplied : R.notFound);
      const parts = [fmt(R.result.approved, { n: sum.approved }, locale)];
      if (sum.failed) parts.push(fmt(R.result.failed, { n: sum.failed }, locale));
      if (sum.skipped) parts.push(fmt(R.result.skipped, { n: sum.skipped }, locale));
      if (sum.waiting) parts.push(fmt(R.result.waiting, { n: sum.waiting }, locale));
      if (sum.needsDates) parts.push(fmt(R.result.needsDates, { n: sum.needsDates }, locale));
      setResult(parts.join(" "));
      setEditing(new Set());
    } catch {
      setResult(L.errors.network);
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    setBusy(true);
    setResult("");
    try {
      let rejected = 0;
      let failed = false;
      for (const b of batches) {
        const ids = b.items.filter((i) => isPending(i) && !isSelected(i.id)).map((i) => i.id);
        if (!ids.length) continue;
        const r = await rejectAction({ batchId: b.id, ids });
        if (r.ok) rejected += r.rejected;
        else failed = true;
      }
      const parts = rejected || !failed ? [fmt(R.result.rejected, { n: rejected }, locale)] : [];
      if (failed) parts.push(R.result.rejectFailed);
      setResult(parts.join(" "));
    } catch {
      setResult(L.errors.network);
    } finally {
      setBusy(false);
    }
  }

  return { pending, selected, rest, isSelected, toggle, drafts, editing, toggleEdit, setField, readings, setReading: (id: string, v: "update" | "correct") => setReadings((r) => ({ ...r, [id]: v })), busy, result, approve, reject };
}

export type ReviewState = ReturnType<typeof useReview>;

/** Every field of a proposed item, editable before approval. */
export function MemoryEditForm({ id, draft, set, locale, labels: L }: { id: string; draft: Draft; set: (k: keyof Draft, v: string) => void; locale: Locale; labels: InboxLabels }) {
  const R = L.review;
  return (
    <div className="ibx-edit-form">
      <div className="field">
        <label className="label" htmlFor={`ibx-k-${id}`}>
          {R.fields.kind}
        </label>
        <select id={`ibx-k-${id}`} className="field-control" value={draft.kind} onChange={(e) => set("kind", e.target.value)}>
          {Object.keys(L.kinds).map((k) => (
            <option key={k} value={k}>
              {labelOf(L.kinds, k)}
            </option>
          ))}
        </select>
      </div>
      <TextField id={`ibx-t-${id}`} dir="auto" label={R.fields.title} value={draft.title} maxLength={300} required onChange={(e) => set("title", e.target.value)} />
      <TextArea id={`ibx-c-${id}`} dir="auto" label={R.fields.content} value={draft.content} rows={4} maxLength={20000} required onChange={(e) => set("content", e.target.value)} />
      <div className="field">
        <label className="label" htmlFor={`ibx-e-${id}`}>
          {R.fields.epistemic}
        </label>
        <select id={`ibx-e-${id}`} className="field-control" value={draft.epistemic_status} onChange={(e) => set("epistemic_status", e.target.value)}>
          {Object.keys(L.epistemic).map((k) => (
            <option key={k} value={k}>
              {labelOf(L.epistemic, k)}
            </option>
          ))}
        </select>
      </div>
      <div className="ibx-dates">
        <DateField id={`ibx-f-${id}`} locale={locale} label={R.fields.validFrom} value={draft.valid_from} onChange={(e) => set("valid_from", e.target.value)} />
        <DateField id={`ibx-u-${id}`} locale={locale} label={R.fields.validTo} value={draft.valid_to} onChange={(e) => set("valid_to", e.target.value)} />
      </div>
      {!draftValid(draft) && <p className="field-error">{R.invalidEdit}</p>}
    </div>
  );
}

/** The items of one batch: proposals with their verified quotes, include box and inline edit. */
export function ReviewItems({ batch, review, locale, labels: L, context: C }: { batch: BatchView; review: ReviewState; locale: Locale; labels: InboxLabels; context?: BatchContext }) {
  const R = L.review;
  const { drafts, editing, isSelected, toggle, toggleEdit, setField, readings, setReading, busy } = review;
  const pending = batch.items.filter(isPending);
  const titleOfProposal = new Map(batch.items.filter((i) => i.memory).map((i) => [i.id, drafts[i.id]?.title ?? i.memory!.title]));
  const approvedIds = new Set(batch.items.filter((i) => i.status === "approved").map((i) => i.id));
  const sourceTitle = batch.source?.title ?? R.deletedSource;

  if (batch.items.length === 0) return <p>{R.empty}</p>;
  return (
    <ul className="ibx-items">
      {batch.items.map((item) => {
        const pendingItem = isPending(item);
        const d = drafts[item.id];
        const isEditing = editing.has(item.id) && Boolean(d);
        const edited = Boolean(d && item.memory && !sameDraft(d, draftOf(item.memory)));
        const checkId = `ibx-inc-${item.id}`;
        const deps = item.link?.dependsOn ?? [];
        const blocked = deps.some((p) => !approvedIds.has(p) && !(pending.some((x) => x.id === p) && isSelected(p)));
        return (
          <li key={item.id} className="ibx-item" data-status={item.redacted ? "redacted" : item.status} data-selected={pendingItem && isSelected(item.id) ? "" : undefined}>
            <div className="ibx-item-head">
              {pendingItem ? (
                <label className="ibx-include">
                  <input id={checkId} type="checkbox" checked={isSelected(item.id)} onChange={() => toggle(item.id)} disabled={busy} />
                  <span className="sr-only">{R.include}</span>
                </label>
              ) : (
                <span className="ibx-include" aria-hidden="true" />
              )}
              <span className="label">
                {item.type === "memory" && item.memory
                  ? labelOf(L.kinds, (d ?? draftOf(item.memory)).kind)
                  : item.type === "merge"
                    ? C?.merge.label ?? item.type
                    : item.change
                      ? R.change.label
                      : R.link}
              </span>
              {item.relayed && <span className="ibx-status label">{fmt(R.relayed[item.relayed.basis], { tool: item.relayed.tool }, locale)}</span>}
              {item.origin === "serendipity" && C && <span className="ibx-status label ibx-serendipity">{C.serendipity}</span>}
              {!pendingItem && <span className="ibx-status label">{item.redacted ? R.status.redacted : R.status[item.status]}</span>}
              {edited && <span className="ibx-status label">{R.edited}</span>}
              {pendingItem && item.memory && (
                <Button variant="quiet" className="ibx-edit" onClick={() => toggleEdit(item)} aria-expanded={isEditing} disabled={busy}>
                  {isEditing ? R.doneEditing : R.edit}
                </Button>
              )}
            </div>

            {item.memory && !isEditing && (
              <div className="ibx-item-body">
                <p className="ibx-title">
                  <bdi>{(d ?? draftOf(item.memory)).title}</bdi>
                </p>
                <p className="ibx-content" dir="auto">{(d ?? draftOf(item.memory)).content}</p>
                <p className="ibx-meta label">
                  <span>{labelOf(L.epistemic, (d ?? draftOf(item.memory)).epistemic_status)}</span>
                  {(d?.valid_from || item.memory.validFrom) && (
                    <span>
                      {R.fields.validFrom} <time suppressHydrationWarning>{fmtDay(d?.valid_from || item.memory.validFrom!, locale)}</time>
                    </span>
                  )}
                  {(d?.valid_to || item.memory.validTo) && (
                    <span>
                      {R.fields.validTo} <time suppressHydrationWarning>{fmtDay(d?.valid_to || item.memory.validTo!, locale)}</time>
                    </span>
                  )}
                </p>
                {item.memory.statedDates.length > 0 && (
                  <ul className="ibx-date-notes">
                    {item.memory.statedDates.map((n, k) => (
                      <li key={k}>
                        {fmt(n.why === "unparseable" ? R.dateNote.unparseable : R.dateNote.notAfterStart, { field: n.field === "valid_from" ? R.fields.validFrom : R.fields.validTo }, locale)}{" "}
                        <bdi className="latin">{n.stated}</bdi>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {item.change && (
              <div className="ibx-item-body">
                {item.change.before && (
                  <div className="ibx-was">
                    <span className="label">{R.change.before}</span>
                    <p className="ibx-content" dir="auto"><strong>{item.change.before.title}</strong></p>
                    <p className="ibx-content" dir="auto">{item.change.before.content}</p>
                  </div>
                )}
                <div>
                  <span className="label">{R.change.after}</span>
                  <p className="ibx-content" dir="auto"><strong>{item.change.title}</strong></p>
                  <p className="ibx-content" dir="auto">{item.change.content}</p>
                </div>
                {pendingItem && !item.change.certain && <p className="field-hint">{R.change.uncertain}</p>}
                {pendingItem && item.change.either && (
                  <fieldset className="ibx-reading">
                    <legend className="label">{R.change.as}</legend>
                    {(["update", "correct"] as const).map((v) => (
                      <label key={v}>
                        <input type="radio" name={`ibx-r-${item.id}`} checked={(readings[item.id] ?? item.change!.changeType) === v} disabled={busy} onChange={() => setReading(item.id, v)} />
                        <span>{R.change[v]}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
              </div>
            )}

            {item.merge && C && (
              <div className="ibx-item-body">
                <dl className="ibx-merge">
                  <div>
                    <dt className="label">{C.merge.keep}</dt>
                    <dd className="ibx-title">
                      <bdi>{item.merge.keep.title ?? "—"}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="label">{C.merge.folded}</dt>
                    <dd className="ibx-title">
                      <bdi>{item.merge.merge.title ?? "—"}</bdi>
                    </dd>
                  </div>
                </dl>
                <p className="ibx-content" dir="auto">{item.merge.reason}</p>
              </div>
            )}

            {item.memory && isEditing && d && (
              <MemoryEditForm id={item.id} draft={d} set={(k, v) => setField(item.id, k, v)} locale={locale} labels={L} />
            )}

            {item.link && (
              <div className="ibx-item-body">
                <p className="ibx-title ibx-link">
                  <bdi>{item.link.from.proposalId ? titleOfProposal.get(item.link.from.proposalId) : item.link.from.title}</bdi>
                  <span className="ibx-rel label">{labelOf(L.relations, item.link.relation)}</span>
                  <bdi>{item.link.to.proposalId ? titleOfProposal.get(item.link.to.proposalId) : item.link.to.title}</bdi>
                </p>
                <p className="ibx-content" dir="auto">{item.link.reason}</p>
                {pendingItem && deps.length > 0 && (
                  <p className="field-hint" data-tone={blocked ? "warn" : undefined}>
                    {blocked ? R.linkBlocked : R.linkWaits}
                  </p>
                )}
              </div>
            )}

            {item.quotes.length > 0 && (
              <details className="ibx-quotes-fold">
                <summary>
                  <span>
                    {R.quote} · <bdi>{item.source?.title ?? sourceTitle}</bdi>
                    {item.quotes.length > 1 && <span className="latin"> ({item.quotes.length})</span>}
                  </span>
                </summary>
              <div className="ibx-quotes">
                {item.quotes.map((q, i) => (
                  <figure key={i} className="ibx-quote">
                    <blockquote>
                      <p dir="auto">{q.quote}</p>
                    </blockquote>
                    <figcaption className="label">
                      {R.quote} · <bdi>{item.source?.title ?? sourceTitle}</bdi>
                    </figcaption>
                  </figure>
                ))}
              </div>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The single approve / reject pair and the polite result line. */
export function ReviewActions({ review, total, locale, labels: L }: { review: ReviewState; total: number; locale: Locale; labels: InboxLabels }) {
  const R = L.review;
  const { pending, selected, rest, busy, result, approve, reject } = review;
  return (
    <div className="ibx-review-actions">
      {pending.length === 0 ? (
        total > 0 && <p>{R.allDecided}</p>
      ) : (
        <>
          <Button variant="solid" onClick={approve} disabled={busy || selected.length === 0}>
            <Icon name="check" />
            {busy ? R.working : fmt(R.approve, { n: selected.length }, locale)}
          </Button>
          <Button variant="quiet" onClick={reject} disabled={busy || rest.length === 0}>
            {fmt(R.rejectRest, { n: rest.length }, locale)}
          </Button>
        </>
      )}
      <p className="ibx-result" role="status" aria-live="polite">
        {result}
      </p>
    </div>
  );
}
