export type AiFailure = "unavailable" | "rate_limited" | "refused" | "invalid_output" | "timeout" | "upstream";

/** A failed AI step. Callers fail closed: nothing derived from a failed call is stored as knowledge. */
export class AiError extends Error {
  readonly reason: AiFailure;
  /** Tokens the provider reported for a call that answered but failed validation (counts only). */
  readonly usage?: { tokensIn: number; tokensOut: number };
  constructor(reason: AiFailure, message: string, usage?: { tokensIn: number; tokensOut: number }) {
    super(message);
    this.reason = reason;
    this.name = "AiError";
    this.usage = usage;
  }
}
