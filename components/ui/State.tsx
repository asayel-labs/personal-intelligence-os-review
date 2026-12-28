import type { ReactNode } from "react";

/** Brass index + mono label, separated from content by a hairline. */
export function SectionHead({
  index,
  label,
  children,
  id,
  as: Tag = "h2",
}: {
  index?: string;
  label: string;
  id?: string;
  children?: ReactNode;
  as?: "h2" | "h3";
}) {
  return (
    <div className="section-head">
      {index && (
        <span className="index latin" aria-hidden="true">
          {index}
        </span>
      )}
      <Tag id={id} className="label">
        {label}
      </Tag>
      {children && <div style={{ marginInlineStart: "auto" }}>{children}</div>}
    </div>
  );
}

export function EmptyState({
  title,
  text,
  action,
  titleAs: Title = "p",
  compact = false,
}: {
  title: string;
  text?: string;
  action?: ReactNode;
  /** h1 when the state is the whole page (not found). */
  titleAs?: "p" | "h1";
  /** One quiet line for secondary sections that are simply empty (no mark, no explanation). */
  compact?: boolean;
}) {
  if (compact)
    return (
      <div className="state state-compact">
        <p className="state-line">{title}</p>
        {action}
      </div>
    );
  return (
    <div className="state">
      <span className="state-mark latin" aria-hidden="true">
        [ ]
      </span>
      <Title className="state-title">{title}</Title>
      {text && <p className="state-text">{text}</p>}
      {action}
    </div>
  );
}

export function ErrorState({
  title,
  text,
  action,
}: {
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div className="state" data-tone="error" role="alert">
      <span className="state-mark latin" aria-hidden="true">
        ⟂
      </span>
      <p className="state-title">{title}</p>
      {text && <p className="state-text">{text}</p>}
      {action}
    </div>
  );
}

export function LoadingState({ label, lines = 6 }: { label: string; lines?: number }) {
  return (
    <div className="skeleton" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} aria-hidden="true" />
      ))}
    </div>
  );
}

export type EvidenceKind =
  | "fact"
  | "inference"
  | "assumption"
  | "conflict"
  | "outdated"
  | "missing"
  | "uncertain"
  | "estimate"
  | "recommendation";

export function EvidenceMark({ kind, children }: { kind: EvidenceKind; children: ReactNode }) {
  return (
    <span className="ev" data-kind={kind}>
      {children}
    </span>
  );
}
