// Small presentational pieces shared by the Evolution and Memory screens (server-safe).
import type { ChangeType, ConflictKind, ConflictRelation, KnowledgeOrigin } from "@/lib/supabase/types";
import { EvidenceMark } from "@/components/ui/State";
import { isPracticalKind } from "@/lib/memory/conflict-judge";
import type { Locale } from "@/lib/i18n/config";
import type { DiffOp } from "@/lib/diff/text";
import { provenanceOf } from "@/lib/memory/timeline";
import type { EvolutionDict, MemoryDict } from "@/components/memory/labels";
import { fill, fmtDay } from "./format";

/** Valid period "from X until Y" (half-open; open-ended when valid_to is null). */
export function Period({ from, to, locale, E }: { from: string; to: string | null; locale: Locale; E: EvolutionDict }) {
  return (
    <span>
      {to
        ? fill(E.period.fromTo, { from: fmtDay(from, locale), to: fmtDay(to, locale) })
        : `${fill(E.period.from, { date: fmtDay(from, locale) })} · ${E.period.openEnded}`}
    </span>
  );
}

/** Change type: label + shape (never color alone). */
export function ChangeTag({ type, E }: { type: ChangeType; E: EvolutionDict }) {
  return (
    <span className="chg" data-change={type} title={E.changeHint[type]}>
      {E.change[type]}
    </span>
  );
}

export function OriginTag({
  row,
  E,
}: {
  row: { change_type: ChangeType; proposal_id?: string | null; origin: KnowledgeOrigin };
  E: EvolutionDict;
}) {
  const p = provenanceOf(row);
  const channel = p === "approved_proposal" && row.origin !== "user" && row.origin !== "connector" ? ` · ${E.origin.channel[row.origin]}` : "";
  return (
    <span className="origin" data-origin={p}>
      {row.origin === "connector" && p === "approved_proposal" ? E.origin.imported : E.origin[p]}
      {channel}
    </span>
  );
}

/** Word diff with semantic <ins>/<del>, visible +/− marks and screen-reader labels. */
export function DiffText({ ops, M }: { ops: DiffOp[]; M: MemoryDict }) {
  return (
    <p className="diff-text" dir="auto">
      {ops.map((o, i) =>
        o.op === "equal" ? (
          <span key={i}>{o.text}</span>
        ) : o.op === "insert" ? (
          <ins key={i} className="diff-ins">
            <span className="sr-only">{M.diff.added}: </span>
            {o.text}
          </ins>
        ) : (
          <del key={i} className="diff-del">
            <span className="sr-only">{M.diff.removed}: </span>
            {o.text}
          </del>
        ),
      )}
    </p>
  );
}

export function VersionNo({ n, current }: { n: number; current?: boolean }) {
  return (
    <span className="vno index latin" data-current={current ? "1" : undefined}>
      v{n}
    </span>
  );
}

/**
 * Conflict label. A logical contradiction is marked as a conflict; a temporal, decision or
 * goal-tension conflict is a *possible* conflict (marked uncertain), never shown as a confirmed
 * contradiction. Untyped rows (older, or flagged by the user) keep the plain relation label.
 */
export function ConflictLabel({ relation, kind, closed, E }: { relation: ConflictRelation; kind: ConflictKind | null; closed?: boolean; E: EvolutionDict }) {
  const C = E.conflicts;
  const text = relation !== "contradicts" || !kind ? C.relation[relation] : isPracticalKind(kind) ? `${C.possible} · ${C.kind[kind]}` : C.kind[kind];
  // An overlap (refines/duplicates) is not a conflict: it reads as a plain label, never the conflict mark.
  if (relation !== "contradicts" && !closed) return <span className="label conf-overlap-label">{text}</span>;
  return (
    <span title={relation === "contradicts" && kind ? C.kindHint[kind] : undefined}>
      <EvidenceMark kind={closed ? "outdated" : isPracticalKind(kind) && relation === "contradicts" ? "uncertain" : "conflict"}>{text}</EvidenceMark>
    </span>
  );
}
