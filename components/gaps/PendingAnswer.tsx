"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { approveAction, rejectAction } from "@/lib/ingest/actions";
import type { Locale } from "@/lib/i18n/config";
import { cleanTitle } from "@/lib/text/brief";
import type { GapLabels } from "./Desk";

type Words = { title: string; content: string };
export type PendingView = {
  batchId: string; question: string | null;
  items: {
    id: string; kind: string; before: Words | null; after: Words | null;
    memory: { kind: string; epistemic_status: string; valid_from: string | null; valid_to: string | null } | null;
    link: { from: string | null; relation: string; to: string | null } | null;
    starts: string | null;
  }[];
};

/** What an answer would change, in pencil: before, after, one approval for the whole answer. */
export function PendingAnswer({ view, locale, labels: L, onDone }: { view: PendingView; locale: Locale; labels: GapLabels; onDone: (text: string) => void }) {
  const P = L.pending;
  const [edits, setEdits] = useState<Record<string, Words>>({});
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ids = view.items.map((i) => i.id);
  const now = (i: PendingView["items"][number]) => edits[i.id] ?? i.after!;

  async function decide(approve: boolean) {
    setBusy(true);
    setError("");
    try {
      if (approve) {
        // A new item is validated with all its fields; a new version accepts its words only.
        const changed = view.items.filter((i) => i.after && edits[i.id]);
        const r = await approveAction({ batchId: view.batchId, selected: ids, edits: Object.fromEntries(changed.map((i) => [i.id, { ...i.memory, ...edits[i.id] }])) });
        if (r.ok && r.approved === ids.length) onDone(P.approved);
        else setError(P.failed);
      } else {
        const r = await rejectAction({ batchId: view.batchId, ids });
        if (r.ok) onDone(P.rejected);
        else setError(L.errors.failed);
      }
    } catch {
      setError(L.errors.network);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="qs-pencil">
      {view.question && <p className="field-hint" dir="auto">{P.from.replace("{question}", view.question)}</p>}
      {view.items.map((i) => {
        const words = i.after && now(i);
        const kept = i.before && words && i.before.title === words.title;
        const same = kept && i.before!.content === words.content;
        // An answer often adds one line to a long item: only the line is shown, the rest is as it was.
        const added = kept && !same && i.before!.content && words.content.startsWith(`${i.before!.content}\n`) ? words.content.slice(i.before!.content.length).trim() : null;
        return (
          <div key={i.id} className="qs-change">
            <p className="label">{i.kind}</p>
            {i.link && (
              <p className="qs-link">
                <bdi>{cleanTitle(i.link.from, locale) || "—"}</bdi> <span className="label">{i.link.relation}</span> <bdi>{cleanTitle(i.link.to, locale) || "—"}</bdi>
              </p>
            )}
            {editing && words ? (
              <div className="qs-edit">
                <TextField id={`qs-t-${i.id}`} dir="auto" label={P.title_field} value={words.title} maxLength={300} onChange={(e) => setEdits((x) => ({ ...x, [i.id]: { ...words, title: e.target.value } }))} />
                <TextArea id={`qs-c-${i.id}`} dir="auto" rows={4} label={P.content_field} value={words.content} maxLength={20000} onChange={(e) => setEdits((x) => ({ ...x, [i.id]: { ...words, content: e.target.value } }))} />
              </div>
            ) : (
              <>
                {i.before && !same && !added && (
                  <div className="qs-before">
                    <span className="label">{P.before}</span>
                    <p dir="auto"><strong>{i.before.title}</strong> {i.before.content}</p>
                  </div>
                )}
                {words && (
                  <div className="qs-after">
                    {i.before && !same && !added && <span className="label">{P.after}</span>}
                    <p dir="auto"><strong>{cleanTitle(words.title, locale)}</strong> {!same && !added && words.content}</p>
                    {added && <p dir="auto"><span className="label">{P.adds}</span> {added}</p>}
                    {same && <p className="field-hint">{P.same}</p>}
                  </div>
                )}
              </>
            )}
            {i.starts && <p className="field-hint">{i.starts}</p>}
          </div>
        );
      })}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="qs-actions">
        <Button variant="solid" disabled={busy} onClick={() => decide(true)}>
          <Icon name="check" />
          {busy ? L.working : P.approve}
        </Button>
        {view.items.some((i) => i.after) && (
          <Button variant="quiet" disabled={busy} aria-expanded={editing} onClick={() => setEditing((v) => !v)}>{editing ? P.doneEditing : P.edit}</Button>
        )}
        <Button variant="quiet" disabled={busy} onClick={() => decide(false)}>{P.reject}</Button>
      </div>
    </article>
  );
}
