// «مصادر المعرفة» — shared shapes. Pure: no I/O, used by providers, sync and tests.
import type { MemoryKind, EpistemicStatus } from "../supabase/types.ts";

export const PROVIDERS = ["github", "google_calendar", "google_drive"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const isProvider = (v: unknown): v is Provider => PROVIDERS.includes(v as Provider);

/** One thing an external source says that may be worth knowing, written by code from its own fields. */
export type Statement = {
  /** Stable id at the provider: the same thing keeps it when its words change. */
  externalId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  epistemic: EpistemicStatus;
  /** When this state began to be true (never later than now). */
  since: string;
  /** Verbatim lines of the source text that say it. */
  quote: string;
  /** Statement this one belongs to (a release belongs to its repository). */
  partOf?: string;
};

export type Skipped = "irrelevant" | "sensitive" | "suspicious" | "unsupported";

/** What reading one resource returned. `null` cursor values are never stored. */
export type Reading =
  | { state: "unchanged" }
  | { state: "gone" }
  | {
      state: "read";
      name?: string;
      url?: string;
      sourceTitle: string;
      /** The original material that was read: stored as a source, quoted as evidence. */
      text: string;
      statements: Statement[];
      /** Statements the provider no longer lists (deleted there). */
      gone: string[];
      skipped: Partial<Record<Skipped, number>>;
      cursor: Record<string, string>;
    };

export type Resource = { externalId: string; name: string; url: string | null; cursor: Record<string, string> };
export type Choice = { externalId: string; name: string; url: string | null; note: string | null };

/** What a provider may ask while reading: the clock, what is already followed, what the owner cares about. */
export type ReadContext = {
  now: string;
  /** External ids already followed: always read again, whatever the relevance rules say. */
  known: ReadonlySet<string>;
  /** True when the text names one of the owner's goals, projects or plans. */
  mentions: (text: string) => boolean;
  /** Text of the last stored reading of this resource (documents: to tell an edited line from a new one). */
  previousText: string | null;
};

export type ErrorCode = "reauth" | "rate_limited" | "forbidden" | "not_found" | "expired_cursor" | "unavailable" | "too_large" | "unsupported" | "invalid_response";

export class ProviderError extends Error {
  code: ErrorCode;
  retryAt: string | null;
  constructor(code: ErrorCode, retryAt: string | null = null) {
    super(code); // a stable code only: provider messages may quote content
    this.code = code;
    this.retryAt = retryAt;
  }
}
