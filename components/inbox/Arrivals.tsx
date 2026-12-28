"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/Field";
import type { RefObject } from "react";
import type { Received } from "@/lib/connectors/service";
import type { Locale } from "@/lib/i18n/config";
import { approveAction, rejectAction } from "@/lib/ingest/actions";
import type { BatchView, ReviewItem } from "@/lib/ingest/queries";
import { brief, cleanTitle } from "@/lib/text/brief";
import { fmt, fmtDay, labelOf, type InboxLabels } from "./format";
import { draftOf, draftValid, MemoryEditForm, sameDraft, type Draft } from "./Review";

type Edit = Draft | { title: string; content: string; change_type: "update" | "correct" };
type Props = { batches: BatchView[]; more: number; log: Received[]; locale: Locale; labels: InboxLabels };

/**
 * «بانتظار موافقتك»: what Claude, ChatGPT and connected accounts suggested, one card per item with
 * its own decision, plus one action for all of them. What was decided is listed below, on demand.
 */
export function Arrivals({ batches, more, log, locale, labels: L }: Props) {
  const A = L.arrivals;
  const items = batches.flatMap((b) => b.items.filter((i) => i.status === "pending" && !i.redacted).map((item) => ({ item, batch: b })));
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const top = useRef<HTMLParagraphElement>(null);
  // What the owner changed on each card, so approving everything keeps it too.
  const edits = useRef(new Map<string, Edit>());

  /** One decision at a time; the card that had focus is gone afterwards, so focus moves to the status line. */
  async function run(act: () => Promise<string>) {
    setBusy(true);
    setNotice("");
    try {
      setNotice(await act());
    } catch {
      setNotice(L.errors.network);
    } finally {
      setBusy(false);
      top.current?.focus();
    }
  }
  const approve = (batch: BatchView, item: ReviewItem, edit: Edit | null) => run(async () => {
    const r = await approveAction({ batchId: batch.id, selected: [item.id], edits: edit ? { [item.id]: edit } : {} });
    return r.ok && r.approved === 1 ? A.approved : r.waiting ? L.review.linkBlocked : r.needsDates ? L.review.invalidEdit : A.failed;
  });
  const reject = (batch: BatchView, item: ReviewItem) => run(async () => {
    const r = await rejectAction({ batchId: batch.id, ids: [item.id] });
    return r.ok && r.rejected === 1 ? A.rejected : L.review.result.rejectFailed;
  });
  const approveAll = () => run(async () => {
    let done = 0;
    for (const b of batches) {
      const selected = items.filter((x) => x.batch === b).map((x) => x.item.id);
      if (selected.length) done += (await approveAction({ batchId: b.id, selected, edits: Object.fromEntries(selected.flatMap((id) => { const e = edits.current.get(id); return e ? [[id, e]] : []; })) })).approved;
    }
    return done === items.length ? fmt(A.approvedAll, { n: done }, locale) : fmt(A.approvedSome, { n: done, left: items.length - done }, locale);
  });

  return (
    <section className="arr" aria-labelledby="arr-h" id="review">
      <header className="arr-head">
        <h2 id="arr-h" className="display display-sm">{A.title}{items.length > 0 && <span className="index latin"> {items.length}</span>}</h2>
        <p className="muted">{items.length ? A.note : A.empty}</p>
      </header>
      <p ref={top} tabIndex={-1} className="arr-notice" role="status" aria-live="polite">{notice}</p>
      {items.length > 0 && (
        <ul className="arr-list">
          {items.map(({ item, batch }) => (
            <Card key={item.id} item={item} batch={batch} busy={busy} locale={locale} labels={L} edits={edits} onApprove={(e) => approve(batch, item, e)} onReject={() => reject(batch, item)} />
          ))}
        </ul>
      )}
      {items.length > 1 && <Button variant="line" className="arr-all" disabled={busy} onClick={approveAll}>{busy ? L.review.working : fmt(A.approveAll, { n: items.length }, locale)}</Button>}
      {more > 0 && <p className="field-hint">{fmt(A.more, { n: more }, locale)}</p>}
      {log.length > 0 && (
        <details className="fold arr-log">
          <summary>{A.log}</summary>
          <ul className="st-log">
            {log.map((r) => (
              <li key={r.id} data-status={r.status}>
                <span dir="auto">{r.memoryId ? <Link className="mem-link" href={`/${locale}/memories/${r.memoryId}`}>{cleanTitle(r.title, locale)}</Link> : cleanTitle(r.title, locale) || A.removed}</span>
                <span className="label">
                  {L.review.status[r.status]} · {r.kind ? labelOf(L.kinds, r.kind) : A.change} · <bdi>{r.from}</bdi> · <time dateTime={r.at} suppressHydrationWarning>{fmtDay(r.at, locale)}</time>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Card({ item, batch, busy, locale, labels: L, edits, onApprove, onReject }: { item: ReviewItem; batch: BatchView; busy: boolean; locale: Locale; labels: InboxLabels; edits: RefObject<Map<string, Edit>>; onApprove: (e: Edit | null) => void; onReject: () => void }) {
  const A = L.arrivals;
  const R = L.review;
  const { memory: m, change: c, link } = item;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(m ? draftOf(m) : null);
  const [words, setWords] = useState({ title: c?.title ?? "", content: c?.content ?? "" });
  const [reading, setReading] = useState<"update" | "correct">(c?.changeType === "correct" ? "correct" : "update");
  const raw = draft ?? (c ? words : null);
  const said = raw ? brief(raw.content, { lang: locale, title: raw.title, max: 200 }) : { text: link?.reason ?? "", more: false };
  const was = c?.before ? brief(c.before.content, { lang: locale, title: c.before.title, max: 160 }).text : "";
  const from = item.relayed?.tool ?? item.source?.title ?? batch.title ?? "";
  const blocked = draft ? !draftValid(draft) : c ? c.changeType !== "retract" && (!words.title.trim() || !words.content.trim()) : false;

  const edit: Edit | null = m && draft
    ? sameDraft(draft, draftOf(m)) ? null : draft
    : c && c.changeType !== "retract" && (words.title !== c.title || words.content !== c.content || reading !== c.changeType) ? { ...words, change_type: reading } : null;
  useEffect(() => {
    const all = edits.current;
    if (edit) all.set(item.id, edit);
    return () => { all.delete(item.id); };
  });

  return (
    <li className="arr-card paper ibx-item" data-status="pending">
      <p className="label arr-meta">
        <strong><bdi>{from}</bdi></strong> · {m ? labelOf(L.kinds, draft!.kind) : c ? A.change : R.link} · <time dateTime={batch.createdAt} suppressHydrationWarning>{fmtDay(batch.createdAt, locale)}</time>
        {item.relayed?.basis === "inferred" && <> · {A.inferred}</>}
      </p>
      <h3 className="ibx-title" dir="auto">{link ? `${link.from.title ?? "—"} · ${labelOf(L.relations, link.relation)} · ${link.to.title ?? "—"}` : cleanTitle(raw?.title, locale)}</h3>
      {editing ? (
        <div className="arr-edit">
          {draft && <MemoryEditForm id={item.id} draft={draft} set={(k, v) => setDraft((d) => ({ ...d!, [k]: v }))} locale={locale} labels={L} />}
          {c && (
            <>
              <TextField id={`arr-t-${item.id}`} dir="auto" label={R.fields.title} value={words.title} maxLength={300} required onChange={(e) => setWords((w) => ({ ...w, title: e.target.value }))} />
              <TextArea id={`arr-c-${item.id}`} dir="auto" rows={4} label={R.fields.content} value={words.content} maxLength={20000} required onChange={(e) => setWords((w) => ({ ...w, content: e.target.value }))} />
            </>
          )}
        </div>
      ) : (
        <>
          {was && <p className="arr-was" dir="auto"><span className="label">{R.change.before}</span> {was}</p>}
          {said.text && <p className="arr-text" dir="auto">{was && <span className="label">{R.change.after} </span>}{said.text}</p>}
        </>
      )}
      {c?.either && (editing || !c.certain) && (
        <fieldset className="ibx-reading">
          <legend className="label">{R.change.as}</legend>
          {(["update", "correct"] as const).map((v) => (
            <label key={v}>
              <input type="radio" name={`arr-r-${item.id}`} checked={reading === v} disabled={busy} onChange={() => setReading(v)} />
              <span>{R.change[v]}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="ibx-review-actions">
        <Button variant="solid" disabled={busy || blocked} onClick={() => onApprove(edit)}>{A.approve}<span className="sr-only">: {raw?.title}</span></Button>
        {(m || (c && c.changeType !== "retract")) && <Button variant="line" disabled={busy} aria-expanded={editing} onClick={() => setEditing((v) => !v)}>{editing ? R.doneEditing : R.edit}</Button>}
        <Button variant="quiet" disabled={busy} onClick={onReject}>{A.reject}<span className="sr-only">: {raw?.title}</span></Button>
      </div>
      <details className="ibx-quotes-fold">
        <summary>{A.details}</summary>
        <div className="arr-details">
          {item.relayed && <p className="field-hint">{fmt(R.relayed[item.relayed.basis], { tool: item.relayed.tool }, locale)}</p>}
          {said.more && raw && <p className="ibx-content" dir="auto">{raw.content}</p>}
          {c?.before && <div className="ibx-was"><span className="label">{R.change.before}</span><p className="ibx-content" dir="auto">{c.before.content}</p></div>}
          {m && <p className="field-hint">{labelOf(L.epistemic, draft!.epistemic_status)}{draft!.valid_from && ` · ${R.fields.validFrom} ${fmtDay(draft!.valid_from, locale)}`}{draft!.valid_to && ` · ${R.fields.validTo} ${fmtDay(draft!.valid_to, locale)}`}</p>}
          {item.quotes.map((q, i) => <blockquote key={i} className="ibx-quote"><p dir="auto">{q.quote}</p></blockquote>)}
          {item.source && <p className="field-hint">{R.from} {item.source.url ? <a className="ibx-inline-link" href={item.source.url} target="_blank" rel="noopener noreferrer"><bdi>{item.source.title}</bdi></a> : <bdi>{item.source.title}</bdi>}</p>}
        </div>
      </details>
    </li>
  );
}
