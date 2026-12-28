"use client";

import Link from "next/link";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/Field";
import { DateField } from "@/components/ui/DateField";
import type { GraphEdge } from "@/lib/graph/model";
import type { Locale } from "@/lib/i18n/config";
import { createLinkAction, retractLinkAction, type ActionState } from "@/lib/memory/actions";
import { evidenceForVersionAction, type EvidenceResult } from "@/lib/memory/read-actions";
import { RELATIONS } from "@/lib/memory/schemas";
import { brief } from "@/lib/text/brief";
import { labelOf, type BrainLabels, type BrainModel, type BrainNode } from "./types";

type Props = {
  node: BrainNode;
  model: BrainModel;
  byId: Map<string, BrainNode>;
  locale: Locale;
  labels: BrainLabels;
  editable: boolean;
  evidenceSys: string | undefined;
  onSelect: (id: string | null) => void;
  inDrawer: boolean;
};

/**
 * What it is first: a title, a few lines and since when. Everything else — links, evidence and source,
 * history, privacy, adding a link and the text as recorded — waits behind one «عرض التفاصيل».
 * Evidence is fetched only when its fold is opened.
 */
export function BrainInspector({ node, model, byId, locale, labels: L, editable, evidenceSys, onSelect, inDrawer }: Props) {
  const links = model.edges.filter((e) => e.from === node.id || e.to === node.id);
  const said = brief(node.excerpt, { lang: locale, title: node.title });
  const period = [L.validSince.replace("{date}", node.validFromLabel), node.validToLabel ? L.validUntil.replace("{date}", node.validToLabel) : L.ongoing].join(" · ");
  const page = `/${locale}/memories/${node.id}`;

  return (
    <article className="brain-detail" aria-labelledby="brain-detail-title">
      <header className="brain-detail-head">
        <p className="brain-detail-meta">
          <span className="brain-swatch" data-kind={node.kind} aria-hidden="true" />
          <span className="label">{labelOf(L.kind, node.kind)}</span>
        </p>
        {!inDrawer && <IconButton icon="close" label={L.deselect} onClick={() => onSelect(null)} />}
      </header>
      <h2 id="brain-detail-title" className="display display-sm" dir="auto">
        {node.title}
      </h2>

      <section className="paper brain-paper" aria-label={L.content}>
        {said.text ? <p className="brain-paper-text" dir="auto">{said.text}</p> : <p className="field-hint">{L.noDescription}</p>}
      </section>
      <p className="field-hint">{period}</p>

      <details key={node.id} className="brain-more">
        <summary className="btn btn-line">{L.details}</summary>
      <div className="brain-folds">
        <Fold title={L.steps.links} count={links.length}>
          <LinkList node={node} links={links} byId={byId} labels={L} editable={editable} onSelect={onSelect} />
        </Fold>
        <Fold title={L.steps.evidence}>
          <Evidence versionId={node.versionId} sys={evidenceSys} labels={L} />
        </Fold>
        <Fold title={L.steps.history} count={node.versionNo}>
          <p className="field-hint">{L.historyText.replace("{v}", String(node.versionNo))}</p>
          <Link href={`${page}#mem-timeline`} className="btn btn-line brain-open">
            {L.openHistory}
          </Link>
        </Fold>
        {node.private !== undefined && (
          <Fold title={L.steps.privacy} tone={node.private ? "private" : undefined}>
            <p className="field-hint">{node.private ? L.privacy.private : L.privacy.allowed}</p>
            <Link href={page} className="brain-jump">
              {L.privacy.change}
            </Link>
          </Fold>
        )}
        {editable ? (
          <Fold title={L.addLink}>
            <LinkForm node={node} targets={model.nodes} labels={L} locale={locale} />
          </Fold>
        ) : (
          <p className="field-hint">{L.readOnlyPast}</p>
        )}
        <Fold title={L.recordedText}>
          {node.recordedTitle && <p dir="auto"><strong>{node.recordedTitle}</strong></p>}
          <p className="brain-paper-text" dir="auto">{node.excerpt}</p>
          <p className="field-hint">
            {labelOf(L.epistemic, node.epistemic)} · {L.recordedOn.replace("{date}", node.recordedLabel)}
            {node.truncated && <> · {L.excerptNote}</>}
          </p>
        </Fold>
      </div>
      <Link href={page} className="btn btn-quiet brain-open">
        {L.openMemory}
      </Link>
      </details>
    </article>
  );
}

/** One question of the inspector. Children mount only while open (nothing is fetched before). */
function Fold({ title, count, defaultOpen = false, tone, children }: { title: string; count?: number; defaultOpen?: boolean; tone?: string; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details className="brain-fold" open={open} data-tone={tone} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span>{title}</span>
        {count !== undefined && <span className="brain-count latin">{count}</span>}
      </summary>
      {open && <div className="brain-fold-body">{children}</div>}
    </details>
  );
}

function errorText(L: BrainLabels, state: ActionState) {
  return state?.error ? L.errors[state.error] : "";
}

function LinkList({
  node,
  links,
  byId,
  labels: L,
  editable,
  onSelect,
}: {
  node: BrainNode;
  links: GraphEdge[];
  byId: Map<string, BrainNode>;
  labels: BrainLabels;
  editable: boolean;
  onSelect: (id: string | null) => void;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [state, retract, pending] = useActionState(retractLinkAction, undefined);
  const title = (id: string) => byId.get(id)?.title ?? "—";
  const side = (id: string) =>
    id === node.id ? (
      <bdi className="brain-link-self" dir="auto">{title(id)}</bdi>
    ) : (
      <button type="button" className="brain-jump" onClick={() => onSelect(id)} dir="auto">
        {title(id)}
      </button>
    );

  return (
    <section className="brain-section" aria-label={L.links}>
      {links.length === 0 ? (
        <p className="field-hint">{L.noLinks}</p>
      ) : (
        <ul className="brain-links">
          {links.map((e) => (
            <li key={e.id} data-c={e.classification} data-rel={e.relation}>
              <p className="label">{e.from === node.id ? L.outgoing : L.incoming}</p>
              <p className="brain-link-line">
                {side(e.from)} <span className="brain-rel">{labelOf(L.relation, e.relation)}</span> {side(e.to)}
              </p>
              <p className="brain-reason" dir="auto">
                <span className="sr-only">{L.reasonLabel}: </span>
                {e.reason}
              </p>
              <p className="brain-link-meta">
                <span className="label" data-c={e.classification}>
                  {L.classification[e.classification]}
                </span>
                <span className="label">{labelOf(L.origin, e.origin)}</span>
              </p>
              {editable &&
                (confirming === e.id ? (
                  <form action={retract} className="brain-confirm">
                    <input type="hidden" name="id" value={e.id} />
                    <p id={`retract-q-${e.id}`}>{L.retractQuestion}</p>
                    <div className="brain-actions">
                      <Button type="submit" variant="line" disabled={pending} aria-describedby={`retract-q-${e.id}`}>
                        {pending ? L.pending : L.retractConfirm}
                      </Button>
                      <Button variant="quiet" onClick={() => setConfirming(null)}>
                        {L.retractCancel}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <Button variant="quiet" className="brain-retract" onClick={() => setConfirming(e.id)}>
                    {L.retract}
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      <p className="field-hint" aria-live="polite" data-tone={state?.error ? "error" : undefined}>
        {state?.ok ? L.retracted : errorText(L, state)}
      </p>
    </section>
  );
}

type EvidenceState = { key: string; result: EvidenceResult | { ok: false; error: "network" } };

function Evidence({ versionId, sys, labels: L }: { versionId: string; sys: string | undefined; labels: BrainLabels }) {
  const key = `${versionId}@${sys ?? "now"}`;
  const [loaded, setLoaded] = useState<EvidenceState | null>(null);
  const current = loaded?.key === key ? loaded.result : null;

  useEffect(() => {
    let live = true;
    evidenceForVersionAction({ versionId, sys }).then(
      (result) => {
        if (live) setLoaded({ key, result });
      },
      () => {
        if (live) setLoaded({ key, result: { ok: false, error: "network" } });
      },
    );
    return () => {
      live = false;
    };
  }, [key, versionId, sys]);

  return (
    <section className="brain-section" aria-label={L.evidence} aria-busy={!current}>
      {!current ? (
        <p className="field-hint" role="status">
          {L.evidenceLoading}
        </p>
      ) : !current.ok ? (
        <p className="field-hint" role="alert">
          {L.evidenceError}
        </p>
      ) : current.items.length === 0 ? (
        <p className="field-hint">{L.evidenceNone}</p>
      ) : (
        <ul className="brain-evidence">
          {current.items.map((ev) => (
            <li key={ev.id}>
              <figure>
                {/* Quotes are source text, untrusted data: rendered as plain text only. */}
                <figcaption className="label">{L.sourceText}</figcaption>
                {ev.quote ? <blockquote className="brain-quote">{ev.quote}</blockquote> : <p className="field-hint">{L.redactedQuote}</p>}
                <p className="brain-cite">
                  <span className="label">{ev.cited?.type === "version" ? L.citedMemory : L.citedSource}</span>{" "}
                  <span>{ev.cited?.title ?? L.sourceUnknown}</span>
                  {ev.stance === "contradicts" && <span className="label brain-stance"> · {L.stanceContradicts}</span>}
                </p>
              </figure>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const EMPTY_LINK = { to: "", relation: "relates_to", reason: "", validFrom: "" };

function LinkForm({ node, targets, labels: L, locale }: { node: BrainNode; targets: BrainNode[]; labels: BrainLabels; locale: Locale }) {
  const others = targets.filter((t) => t.id !== node.id).sort((a, b) => a.title.localeCompare(b.title, locale));
  // Controlled fields: values survive a failed attempt, and are cleared only after a link is created.
  const [values, setValues] = useState(EMPTY_LINK);
  const [state, action, pending] = useActionState<ActionState, FormData>(async (prev, fd) => {
    const result = await createLinkAction(prev, fd);
    if (result?.ok) setValues(EMPTY_LINK);
    return result;
  }, undefined);
  const f = state?.fields ?? {};
  const set = (name: keyof typeof EMPTY_LINK) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value }));

  if (others.length === 0) {
    return (
      <section className="brain-section">
        <p className="field-hint">{L.noTargets}</p>
      </section>
    );
  }

  return (
    <section className="brain-section" aria-label={L.addLink}>
      <form action={action} className="brain-form" noValidate>
        <input type="hidden" name="from" value={node.id} />
        <div className="field">
          <label htmlFor="brain-to" className="label">
            {L.target}
          </label>
          <select
            id="brain-to"
            name="to"
            className="field-control"
            value={values.to}
            onChange={set("to")}
            required
            aria-invalid={f.to ? true : undefined}
            aria-describedby={f.to ? "brain-to-error" : undefined}
          >
            <option value="" disabled>
              {L.targetPlaceholder}
            </option>
            {others.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} · {labelOf(L.kind, t.kind)}
              </option>
            ))}
          </select>
          {f.to && (
            <p id="brain-to-error" className="field-error" role="alert">
              {L.errors.target}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="brain-relation" className="label">
            {L.relationField}
          </label>
          <select
            id="brain-relation"
            name="relation"
            className="field-control"
            value={values.relation}
            onChange={set("relation")}
            required
            aria-invalid={f.relation ? true : undefined}
            aria-describedby={f.relation ? "brain-relation-error" : undefined}
          >
            {RELATIONS.map((r) => (
              <option key={r} value={r}>
                {labelOf(L.relation, r)}
              </option>
            ))}
          </select>
          {f.relation && (
            <p id="brain-relation-error" className="field-error" role="alert">
              {L.errors.relation}
            </p>
          )}
        </div>
        <TextArea
          id="brain-reason"
          name="reason"
          label={L.reason}
          hint={L.reasonHint}
          required
          maxLength={1000}
          rows={3}
          value={values.reason}
          onChange={set("reason")}
          error={f.reason ? L.errors.reason : undefined}
        />
        <DateField
          id="brain-valid-from"
          name="validFrom"
          locale={locale}
          label={L.validFrom}
          hint={L.validFromHint}
          value={values.validFrom}
          onChange={set("validFrom")}
          error={f.validFrom || f.validTo ? L.errors.date : undefined}
        />
        <div className="brain-actions">
          <Button type="submit" variant="solid" disabled={pending}>
            {pending ? L.pending : L.submitLink}
          </Button>
          <p className="field-hint" aria-live="polite" data-tone={state?.error ? "error" : undefined}>
            {state?.ok ? L.linkAdded : errorText(L, state)}
          </p>
        </div>
      </form>
    </section>
  );
}
