"use client";

import Link from "next/link";
import { Fragment, useId, useMemo, useState } from "react";
import { fmtDay } from "@/components/evolution/format";
import type { Locale } from "@/lib/i18n/config";
import { answerLayout, assumptionLine, citeKey, mergeRestatements, numberSources } from "@/lib/evidence/present";
import { blocks, type Inline } from "@/lib/evidence/markdown";
import { EvidenceMark } from "@/components/ui/State";
import type { CheckedClaim, CitationCheck } from "@/lib/evidence/types";
import type { SourceRef } from "@/lib/assistant/answer";
import { CiteMeta, Original, Provenance, type ClaimLabels } from "./ClaimList";

export type ProseLabels = ClaimLabels & {
  sourcesCount: string;
  details: string;
  closeCard: string;
  /** Prefix of an estimate's assumptions ("assuming"). */
  assumes: string;
};

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

type Open = { key: string; claim: number } | null;

/**
 * An answer that reads like an answer (EE3): the direct answer first with its type named once,
 * then short points, conflicts, and what is missing. A kind is named only where it changes; a
 * reasoned claim shows the assumptions it rests on, also when the checks demoted it. Each source is numbered once; opening a number shows
 * the source, the quote, its date and a way into the memory; the two verification layers, the version
 * and the original text sit one step further, under "details". Model text is rendered as minimal,
 * safe Markdown. Presentation only: the checked claims are unchanged.
 */
export function AnswerProse({ claims, sources, locale, labels: L }: { claims: CheckedClaim[]; sources: SourceRef[]; locale: string; labels: ProseLabels }) {
  const merged = useMemo(() => mergeRestatements(claims), [claims]);
  const numbers = useMemo(() => numberSources(merged), [merged]);
  const byRef = useMemo(() => new Map(sources.map((s) => [`${s.type}:${s.id}`, s])), [sources]);
  const layout = useMemo(() => answerLayout(merged), [merged]);
  const [open, setOpen] = useState<Open>(null);
  const uid = useId();

  const claim = (i: number) => {
    const c = merged[i];
    const nums = [...new Set(c.citations.map((x) => numbers.get(citeKey(x))!))].sort((a, b) => a - b);
    const card = open?.claim === i ? c.citations.find((x) => citeKey(x) === open.key) : undefined;
    return {
      body: (
        <>
          {layout.marked.has(i) && (
            <span className="answer-mark" data-kind={c.kind}>
              {L.evidence[c.kind]}
            </span>
          )}
          <Md text={c.text} />
          {nums.map((n) => {
            const x = c.citations.find((y) => numbers.get(citeKey(y)) === n)!;
            const isOpen = open?.claim === i && open.key === citeKey(x);
            return (
              <button
                key={n}
                type="button"
                className="cite-num latin"
                data-ok={x.ok ? "1" : "0"}
                aria-expanded={isOpen}
                aria-controls={`${uid}-card-${i}`}
                aria-label={`${L.citation} ${n}`}
                onClick={() => setOpen(isOpen ? null : { key: citeKey(x), claim: i })}
              >
                {n}
              </button>
            );
          })}
          {c.kind !== "missing" && assumptionLine(c.assumptions) ? (
            <span className="answer-assume">
              {L.assumes}: <Md text={assumptionLine(c.assumptions)!} />
            </span>
          ) : null}
        </>
      ),
      card: card ? (
        <SourceCard id={`${uid}-card-${i}`} n={numbers.get(citeKey(card))!} claim={c} cite={card} src={byRef.get(citeKey(card))} locale={locale} L={L} onClose={() => setOpen(null)} />
      ) : null,
    };
  };

  const lead = layout.lead === null ? null : claim(layout.lead);
  return (
    <div className="answer">
      {lead && layout.lead !== null && (
        <div className="answer-head">
          <p className="answer-type">
            <EvidenceMark kind={merged[layout.lead].kind}>{L.evidence[merged[layout.lead].kind]}</EvidenceMark>
          </p>
          <p className="answer-lead" dir="auto" data-kind={merged[layout.lead].kind}>
            {lead.body}
          </p>
          {lead.card}
        </div>
      )}
      {layout.points.length > 0 && (
        <ul className="answer-points" role="list">
          {layout.points.map((i) => {
            const r = claim(i);
            return (
              <li key={i} dir="auto" data-kind={merged[i].kind}>
                {r.body}
                {r.card}
              </li>
            );
          })}
        </ul>
      )}
      {[...layout.conflicts, ...layout.missing].map((i) => {
        const r = claim(i);
        return (
          <Fragment key={i}>
            <p className="answer-p" dir="auto" data-kind={merged[i].kind}>
              {r.body}
            </p>
            {r.card}
          </Fragment>
        );
      })}
      <SourcesFold numbers={numbers} claims={merged} byRef={byRef} locale={locale} L={L} />
    </div>
  );
}

/** Model text as minimal Markdown (lib/evidence/markdown): never HTML, never links. */
function Md({ text }: { text: string }) {
  const bs = blocks(text);
  const run = (xs: Inline[]) => xs.map((x, k) => (x.t === "strong" ? <strong key={k}>{x.v}</strong> : x.t === "code" ? <code key={k}>{x.v}</code> : <Fragment key={k}>{x.v}</Fragment>));
  if (bs.length === 1 && bs[0].t === "p") return <>{run(bs[0].v)} </>;
  return (
    <>
      {bs.map((b, k) =>
        b.t === "p" ? (
          <span key={k} className="answer-line">
            {run(b.v)}{" "}
          </span>
        ) : b.ordered ? (
          <ol key={k} className="answer-md-list">
            {b.items.map((it, j) => (
              <li key={j}>{run(it)}</li>
            ))}
          </ol>
        ) : (
          <ul key={k} className="answer-md-list">
            {b.items.map((it, j) => (
              <li key={j}>{run(it)}</li>
            ))}
          </ul>
        ),
      )}
    </>
  );
}

function hrefOf(locale: string, cite: CitationCheck, src?: SourceRef) {
  const memoryId = cite.record?.memoryId ?? src?.memoryId;
  const sourceId = cite.record?.sourceId ?? src?.sourceId;
  if (memoryId) return { memoryId, href: `/${locale}/memories/${memoryId}${cite.type === "version" ? `?v=${cite.id}#v-${cite.id}` : ""}` };
  if (sourceId) return { memoryId: null, href: `/${locale}/inbox?source=${sourceId}` };
  return { memoryId: null, href: null };
}

function SourceCard({ id, n, claim, cite, src, locale, L, onClose }: { id: string; n: number; claim: CheckedClaim; cite: CitationCheck; src?: SourceRef; locale: string; L: ProseLabels; onClose: () => void }) {
  const { memoryId, href } = hrefOf(locale, cite, src);
  const date = cite.record?.validFrom ?? cite.record?.recordedAt;
  const supportDowngraded = claim.support && claim.support !== "supports" && claim.support !== "unchecked" && claim.kind !== claim.proposedKind && !claim.downgraded;
  return (
    <div id={id} className="source-card paper" role="region" aria-label={`${L.citation} ${n}`}>
      <p className="source-card-head">
        <span className="source-card-n latin">{n}</span>
        <bdi className="source-card-title">{cite.record?.title ?? src?.title ?? "—"}</bdi>
        {date && <span className="source-card-date">{fmtDay(date, locale as Locale)}</span>}
        <button type="button" className="source-card-close" onClick={onClose} aria-label={L.closeCard}>
          ×
        </button>
      </p>
      {cite.quote && (
        <blockquote className="ev-quote" dir="auto">
          {cite.quote}
        </blockquote>
      )}
      {!cite.ok && <p className="ev-check" data-ok="0">{L.check[cite.failure ?? "not_found"]}</p>}
      <p className="ev-links">
        {href && (
          <Link href={href} className="btn btn-quiet">
            {cite.type === "version" ? L.openMemory : L.openSource}
          </Link>
        )}
      </p>
      <details className="source-card-more">
        <summary>{L.details}</summary>
        {cite.ok && <p className="ev-check" data-ok="1">{cite.quote ? L.check.verified : L.check.unquoted}</p>}
        {cite.ok && claim.support && claim.kind !== "missing" && (
          <p className="ev-support">
            <span className="label">{L.support.label}</span> {L.support[claim.support]}
          </p>
        )}
        {claim.downgraded && <p className="claim-note">{L.downgraded[claim.downgraded]}</p>}
        {supportDowngraded && <p className="claim-note">{L.supportDowngrade}</p>}
        <Provenance type={cite.type} record={cite.record} L={L.provenance} />
        {L.cite && <CiteMeta type={cite.type} record={cite.record} locale={locale as Locale} L={L.cite} />}
        {L.cite && <Original type={cite.type} id={cite.id} L={L.cite} />}
        {L.cite && memoryId && (
          <p className="ev-links">
            <Link href={`/${locale}/brain?node=${memoryId}`} className="btn btn-quiet">
              {L.cite.inBrain}
            </Link>
          </p>
        )}
      </details>
    </div>
  );
}

function SourcesFold({ numbers, claims, byRef, locale, L }: { numbers: Map<string, number>; claims: CheckedClaim[]; byRef: Map<string, SourceRef>; locale: string; L: ProseLabels }) {
  if (!numbers.size) return null;
  const first = new Map<string, CitationCheck>();
  for (const c of claims) for (const x of c.citations) if (!first.has(citeKey(x)) || (!first.get(citeKey(x))!.ok && x.ok)) first.set(citeKey(x), x);
  return (
    <details className="answer-sources">
      <summary>{fill(L.sourcesCount, { n: numbers.size })}</summary>
      <ol>
        {[...numbers.entries()].map(([key, n]) => {
          const cite = first.get(key)!;
          const src = byRef.get(key);
          const { href } = hrefOf(locale, cite, src);
          const title = cite.record?.title ?? src?.title ?? "—";
          return (
            <li key={key} value={n} data-ok={cite.ok ? "1" : "0"}>
              {href ? (
                <Link href={href} dir="auto">
                  {title}
                </Link>
              ) : (
                <bdi>{title}</bdi>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
