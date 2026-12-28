// Maps database errors (SQLSTATE from guard triggers / RPCs) to stable, user-safe categories.
// Raw messages are never shown to users (they may mention internal names).
export type MemoryErrorKind = "not_found" | "stale" | "invalid" | "forbidden" | "overlap" | "unauthenticated" | "merged" | "unknown";

export class MemoryError extends Error {
  readonly kind: MemoryErrorKind;
  constructor(kind: MemoryErrorKind) {
    super(kind);
    this.kind = kind;
    this.name = "MemoryError";
  }
}

export function classifyDbError(err: { code?: string; message?: string } | null | undefined): MemoryErrorKind {
  if (!err) return "unknown";
  switch (err.code) {
    case "P0002":
    case "23503":
      return "not_found";
    case "40001":
      return "stale";
    case "22023":
    case "23514":
    case "22P02":
    case "22007":
    case "22008":
    case "23502":
      return "invalid";
    case "23P01":
      return "overlap";
    case "55000":
      return "merged";
    case "42501":
      return /not authenticated/i.test(err.message ?? "") ? "unauthenticated" : "forbidden";
    case "PGRST301":
    case "PGRST302":
      return "unauthenticated";
    default:
      return "unknown";
  }
}

export function toMemoryError(err: { code?: string; message?: string } | null | undefined) {
  return new MemoryError(classifyDbError(err));
}
