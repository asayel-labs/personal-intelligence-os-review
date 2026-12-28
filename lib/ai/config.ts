// AI provider and model choices (owner decision 2026-12-01: OpenAI is the only provider).
// Three tiers, chosen by a measured run on a real Arabic evidence task (latency, verbatim quoting,
// schema compliance) and by each model's tier within its family. Override per deployment with env
// vars without code changes. Settings shows token counts and a cost computed from them at list
// price (lib/ai/budget.ts), labelled as an approximation of the invoice.
export const MODELS = {
  /** Assistant answers, Council assessments and synthesis: quality first. */
  reasoning: process.env.AI_MODEL_REASONING || "gpt-5.4",
  /** Extraction, conflict detection, Council cross-review and disagreement map: fast and cheaper. */
  fast: process.env.AI_MODEL_FAST || "gpt-5.4-mini",
  /** Support checks (entailment judging) — narrow, high-volume: smallest tier. */
  judge: process.env.AI_MODEL_JUDGE || "gpt-5.4-nano",
  embedding: "text-embedding-3-small",
} as const;

export const EMBEDDING_DIM = 1536;

/** Per-user hourly call ceilings, enforced from usage_events before each call. */
export const HOURLY_LIMITS: Record<UsageKind, number> = {
  embedding: 600,
  extraction: 60,
  assistant: 60,
  council: 60,
  dream: 30,
  support_check: 300,
  // Narrative of «تحوّلاتي»: one call per new, uncached period selection.
  evolution: 12,
};

export type UsageKind = "embedding" | "extraction" | "assistant" | "council" | "dream" | "support_check" | "evolution";
