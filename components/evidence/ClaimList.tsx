"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { EvidenceMark } from "@/components/ui/State";
import { fmtDay } from "@/components/evolution/format";
import type { Locale } from "@/lib/i18n/config";
import { citedOriginalAction } from "@/lib/memory/read-actions";
import type { CheckedClaim, ClaimKind } from "@/lib/evidence/types";
import type { SourceRef } from "@/lib/assistant/answer";

export type ClaimLabels = {
  evidence: Record<ClaimKind, string>;
  citation: string;
  openMemory: string;
  openSource: string;
  /** Where a citation leads (DD6): the version used, its dates, the node, the original text. */
  cite?: { version: string; recorded: string; about: string; inBrain: string; original: string; originalNone: string; loading: string; failed: string };
  check: Record<"verified" | "unquoted" | "not_found" | "not_visible_at_as_of" | "quote_mismatch" | "missing_quote" | "quote_too_short", string>;
  support: Record<"label" | "supports" | "partial" | "does_not_support" | "unchecked", string>;
  downgraded: Record<NonNullable<CheckedClaim["downgraded"]>, string>;
  supportDowngrade: string;
  provenance: {
    approvedProposal: string;
    written: string;
    sourceMaterial: string;
    via: string;
    source: string;
    channel: Record<string, string>;
  };
};

/**
 * Evidence-mode answer: a list of typed claims. Every citation chip opens its evidence inline
 * (no modal): the verbatim quote, the source, the deterministic check (layer 1) and the
 * AI-checked support verdict (layer 2), labelled separately and never as proof.
 */
export function ClaimList({ claims, sources, locale, labels: L }: { claims: CheckedClaim[]; sources: SourceRef[]; locale: string; labels: ClaimLabels }) {
  const byId = new Map(sources.map((s) => [`${s.type}:${s.id}`, s]));
  return (
    <ol className="claims">
      {claims.map((c, i) => (
        <ClaimItem key={i} claim={c} byId={byId} locale={locale} L={L} />
      ))}
    </ol>
  );
}

function ClaimItem({ claim, byId, locale, L }: { claim: CheckedClaim; byId: Map<string, SourceRef>; locale: string; L: ClaimLabels }) {
  const [open, setOpen] = useState<number | null>(null);
  const uid = useId();
  const supportDowngraded = claim.support && claim.support !== "supports" && claim.support !== "unchecked" && claim.kind !== claim.proposedKind && !claim.downgraded;
  return (
    <li className="claim" data-kind={claim.kind}>
      <p className="claim-kind">
        <EvidenceMark kind={claim.kind}>{L.evidence[claim.kind]}</EvidenceMark>
      </p>
      <p className="claim-text" dir="auto">
        {claim.text}
        {claim.citations.map((c, n) => (
          <button
            key={n}
            type="button"
            className="cite-chip latin"
            data-ok={c.ok ? "1" : "0"}
            aria-expanded={open === n}
            aria-controls={`${uid}-ev-${n}`}
            aria-label={`${L.citation} ${n + 1}`}
            onClick={() => setOpen(open === n ? null : n)}
          >
            {n + 1}
          </button>
        ))}
      </p>
      {claim.downgraded && <p className="claim-note">{L.downgraded[claim.downgraded]}</p>}
      {supportDowngraded && <p className="claim-note">{L.supportDowngrade}</p>}
      {claim.citations.map((c, n) => {
        if (open !== n) return null;
        const src = byId.get(`${c.type}:${c.id}`);
        const memoryId = c.record?.memoryId ?? src?.memoryId;
        const sourceId = c.record?.sourceId ?? src?.sourceId;
        // The memory page opens on the very version the answer used (?v= opens that sheet).
        const href = memoryId ? `/${locale}/memories/${memoryId}${c.type === "version" ? `?v=${c.id}#v-${c.id}` : ""}` : sourceId ? `/${locale}/inbox?source=${sourceId}` : null;
        return (
          <div key={n} id={`${uid}-ev-${n}`} className="ev-panel paper" role="region" aria-label={`${L.citation} ${n + 1}`}>
            <p className="label" dir="auto">{c.record?.title ?? src?.title}</p>
            <Provenance type={c.type} record={c.record} L={L.provenance} />
            {L.cite && <CiteMeta type={c.type} record={c.record} locale={locale as Locale} L={L.cite} />}
            {c.quote && (
              <blockquote className="ev-quote" dir="auto">
                {c.quote}
              </blockquote>
            )}
            <p className="ev-check" data-ok={c.ok ? "1" : "0"}>
              {c.ok ? (c.quote ? L.check.verified : L.check.unquoted) : L.check[c.failure ?? "not_found"]}
            </p>
            {c.ok && claim.support && claim.kind !== "missing" && (
              <p className="ev-support">
                <span className="label">{L.support.label}</span> {L.support[claim.support]}
              </p>
            )}
            {L.cite && <Original type={c.type} id={c.id} L={L.cite} />}
            <p className="ev-links">
              {href && (
                <Link href={href} className="btn btn-quiet">
                  {c.type === "version" ? L.openMemory : L.openSource}
                </Link>
              )}
              {L.cite && memoryId && (
                <Link href={`/${locale}/brain?node=${memoryId}`} className="btn btn-quiet">
                  {L.cite.inBrain}
                </Link>
              )}
            </p>
          </div>
        );
      })}
    </li>
  );
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

/**
 * Which version was used and when it was recorded — kept apart from when it was true, so an import
 * date never reads as the event date. Stored answers from before these fields simply show less.
 */
export function CiteMeta({ type, record, locale, L }: { type: "version" | "chunk"; record?: CheckedClaim["citations"][number]["record"]; locale: Locale; L: NonNullable<ClaimLabels["cite"]> }) {
  if (!record?.recordedAt) return null;
  return (
    <p className="ev-meta">
      {type === "version" && record.versionNo != null && <span>{fill(L.version, { n: record.versionNo })}</span>}
      {type === "version" && record.validFrom && <span>{fill(L.about, { date: fmtDay(record.validFrom, locale) })}</span>}
      <span>{fill(L.recorded, { date: fmtDay(record.recordedAt, locale) })}</span>
    </p>
  );
}

/** The cited record's full text, fetched only when asked for (nothing is copied into the answer). */
export function Original({ type, id, L }: { type: "version" | "chunk"; id: string; L: NonNullable<ClaimLabels["cite"]> }) {
  const [state, setState] = useState<{ s: "idle" | "loading" | "failed" } | { s: "done"; text: string | null }>({ s: "idle" });
  const load = async () => {
    if (state.s !== "idle" && state.s !== "failed") return;
    setState({ s: "loading" });
    try {
      const r = await citedOriginalAction({ type, id });
      setState(r.ok ? { s: "done", text: r.text } : { s: "failed" });
    } catch {
      setState({ s: "failed" });
    }
  };
  return (
    <details className="ev-original" onToggle={(e) => (e.currentTarget.open ? void load() : undefined)}>
      <summary className="btn btn-quiet">{L.original}</summary>
      {state.s === "loading" && <p className="muted" role="status">{L.loading}</p>}
      {state.s === "failed" && <p className="muted" role="status">{L.failed}</p>}
      {state.s === "done" &&
        (state.text ? (
          <p className="ev-original-text" dir="auto">
            {state.text}
          </p>
        ) : (
          <p className="muted">{L.originalNone}</p>
        ))}
    </details>
  );
}

/** Where a cited record comes from and whether it is approved knowledge. */
export function Provenance({ type, record, L }: { type: "version" | "chunk"; record?: CheckedClaim["citations"][number]["record"]; L: ClaimLabels["provenance"] }) {
  if (!record) return null;
  if (type === "chunk") return <p className="ev-prov">{L.sourceMaterial}</p>;
  // Records checked before provenance was carried (stored answers) say nothing rather than guess.
  if (record.viaProposal === undefined) return null;
  const channel = record.origin ? L.channel[record.origin] : null;
  return (
    <p className="ev-prov">
      {record.viaProposal ? L.approvedProposal : L.written}
      {channel && ` · ${L.via} ${channel}`}
      {record.sourceTitle && (
        <>
          {" · "}
          {L.source}: <bdi>{record.sourceTitle}</bdi>
        </>
      )}
    </p>
  );
}
