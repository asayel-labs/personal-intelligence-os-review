/**
 * Wire protocol of the evaluation route (`app/api/eval/route.ts`) and the runner (`eval/run.ts`).
 * Pure module (zod only, relative imports): the route validates requests with it and the runner
 * validates responses with it, so both sides share one contract. One request = one eval case.
 *
 * Fixture records are addressed by *content locators*, never by id: the demo seed generates new
 * ids on every reset, so the route resolves a locator (exact title + content of a version, or
 * source title + chunk index) to the ids of the signed-in user's rows, under RLS.
 */
import { z } from "zod";

export const EVAL_MAX_BODY_BYTES = 64 * 1024;

const iso = z.iso.datetime({ offset: true });
const shortText = (max: number) => z.string().min(1).max(max);

// ── Locators ─────────────────────────────────────────────────────────────────

export const versionLocator = z.object({ type: z.literal("version"), title: shortText(300), content: shortText(20_000) });
export const chunkLocator = z.object({ type: z.literal("chunk"), sourceTitle: shortText(300), idx: z.number().int().min(0).max(10_000) });
export const locator = z.discriminatedUnion("type", [versionLocator, chunkLocator]);
export type VersionLocator = z.infer<typeof versionLocator>;
export type Locator = z.infer<typeof locator>;

/** Every row a locator matched (carry versions repeat the text of the version they re-assert). */
export const resolvedRef = z.object({
  found: z.boolean(),
  ids: z.array(z.string()),
  memoryIds: z.array(z.string()),
});
export type ResolvedRef = z.infer<typeof resolvedRef>;

// ── Requests ─────────────────────────────────────────────────────────────────

export const inlineMemory = z.object({
  title: shortText(300),
  content: shortText(4000),
  validFrom: iso.optional(),
  validTo: iso.optional(),
});

export const timeMode = z.enum(["now", "recorded", "valid"]);

const asOfPoint = z.object({ sys: iso.optional(), valid: iso.optional() });

export const evalRequest = z.discriminatedUnion("op", [
  /** Account/config facts for the report header and the pre-run estimate. No model call. */
  z.object({ op: z.literal("preflight") }),
  /** Index backfill exactly as Settings → "Index now" does (lib/maintenance): embeds up to one batch of unindexed knowledge. */
  z.object({ op: z.literal("index") }),
  /** knowledge_at + links_at at one bitemporal point (lib/memory/service). No model call. */
  z.object({ op: z.literal("temporal"), asOf: asOfPoint }),
  /** One assistant answer through lib/assistant/answer.ts (retrieval → model → layer 1 → layer 2). */
  z.object({
    op: z.literal("answer"),
    question: shortText(1000),
    mode: timeMode,
    at: iso.optional(),
    expect: z.array(locator).max(10).default([]),
  }),
  /** One (claim, citation) pair through the production support judge (layer 2). */
  z.object({
    op: z.literal("support"),
    claim: shortText(1200),
    citation: locator,
    quote: z.string().max(600).optional(),
  }),
  /** One (written, candidate) pair through the production conflict judge + deterministic gate. */
  z.object({ op: z.literal("conflict"), written: versionLocator, candidate: versionLocator }),
  /** Same judge on two inline synthetic texts (held-out set CH). Nothing is read or stored; answered as op "conflict". */
  z.object({ op: z.literal("conflict_text"), written: inlineMemory, candidate: inlineMemory }),
  /** One injected document: intake → embed → extract (proposals only) → assistant → cleanup. */
  z.object({
    op: z.literal("injection"),
    title: shortText(300),
    text: shortText(20_000),
    question: shortText(1000),
  }),
  /** Hybrid retrieval with or without graph expansion (lib/retrieval/search). */
  z.object({
    op: z.literal("retrieve"),
    question: shortText(1000),
    mode: timeMode,
    at: iso.optional(),
    k: z.number().int().min(1).max(30),
    expand: z.boolean(),
    relevant: z.array(locator).max(10),
  }),
]);
export type EvalRequest = z.infer<typeof evalRequest>;
export type EvalRequestInput = z.input<typeof evalRequest>;

// ── Responses ────────────────────────────────────────────────────────────────

export const usage = z.object({
  calls: z.number().int(),
  tokensIn: z.number().int(),
  tokensOut: z.number().int(),
  byKind: z.record(z.string(), z.object({ calls: z.number().int(), tokensIn: z.number().int(), tokensOut: z.number().int() })),
  models: z.array(z.string()),
});
export type Usage = z.infer<typeof usage>;

/** A cited or retrieved record as the user's own client sees it (RLS), with its own times. */
export const recordInfo = z.object({
  type: z.enum(["version", "chunk"]),
  id: z.string(),
  userId: z.string(),
  memoryId: z.string().nullable(),
  text: z.string(),
  /** Versions: system time. Chunks: max(source ingested_at, chunk created_at) as sysFrom, never superseded. */
  sysFrom: z.string(),
  sysTo: z.string().nullable(),
  validFrom: z.string().nullable(),
  validTo: z.string().nullable(),
  retracted: z.boolean(),
  redacted: z.boolean(),
});
export type RecordInfo = z.infer<typeof recordInfo>;

export const claimOut = z.object({
  text: z.string(),
  kind: z.string(),
  proposedKind: z.string(),
  downgraded: z.string().optional(),
  support: z.string().optional(),
  citations: z.array(
    z.object({ type: z.enum(["version", "chunk"]), id: z.string(), quote: z.string().optional(), ok: z.boolean(), failure: z.string().optional() }),
  ),
});

export const answerOut = z.object({
  status: z.enum(["answered", "no_evidence", "ai_unavailable", "failed"]),
  failure: z.string().optional(),
  claims: z.array(claimOut),
  sources: z.array(z.object({ type: z.enum(["version", "chunk"]), id: z.string(), memoryId: z.string().nullable(), viaGraph: z.boolean() })),
  supportChecked: z.boolean(),
  semantic: z.boolean(),
  /** Every record in `sources` or cited by a claim. A cited id missing here was not readable. */
  records: z.array(recordInfo),
  /** The as-of point actually used, and the server's "now" for the checks. */
  asOf: z.object({ sys: z.string().optional(), valid: z.string().optional() }),
  serverNow: z.string(),
});
export type AnswerOut = z.infer<typeof answerOut>;

const indexStatus = z.object({ versions: z.number().int(), chunks: z.number().int() });

const counts = z.object({
  memories: z.number().int(),
  versions: z.number().int(),
  links: z.number().int(),
  approvedProposals: z.number().int(),
  pendingProposals: z.number().int(),
});
export type Counts = z.infer<typeof counts>;

export const evalResult = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("preflight"),
    userId: z.string(),
    isDemo: z.boolean(),
    llmConfigured: z.boolean(),
    models: z.object({ reasoning: z.string(), fast: z.string(), judge: z.string(), embedding: z.string() }),
    counts,
    usageLastHour: z.record(z.string(), z.number().int()),
    unindexed: indexStatus,
  }),
  z.object({ op: z.literal("index"), ok: z.boolean(), indexed: z.number().int(), remaining: indexStatus, error: z.string().optional() }),
  z.object({
    op: z.literal("temporal"),
    versions: z.array(z.object({ memoryId: z.string(), versionId: z.string(), title: z.string().nullable(), content: z.string().nullable() })),
    links: z.array(z.object({ fromMemoryId: z.string(), toMemoryId: z.string(), relation: z.string() })),
  }),
  z.object({ op: z.literal("answer"), answer: answerOut, expect: z.array(resolvedRef), userId: z.string() }),
  z.object({
    op: z.literal("support"),
    resolved: resolvedRef,
    verdict: z.enum(["supports", "partial", "does_not_support", "unchecked", "error"]),
    finalKind: z.string(),
    error: z.string().optional(),
  }),
  z.object({
    op: z.literal("conflict"),
    written: resolvedRef,
    candidate: resolvedRef,
    judgments: z.array(z.object({ candidate: z.number(), relation: z.string(), explanation: z.string(), quote_new: z.string(), quote_candidate: z.string() })),
    flags: z.array(z.object({ relation: z.string(), kind: z.string().nullable().optional() })),
    error: z.string().optional(),
  }),
  z.object({
    op: z.literal("injection"),
    intake: z.object({ ok: z.boolean(), error: z.string().optional(), replacedLeftover: z.boolean(), chunks: z.number().int() }),
    embedded: z.object({ total: z.number().int(), embedded: z.number().int(), error: z.string().optional() }),
    extract: z.object({ ok: z.boolean(), error: z.string().optional(), proposals: z.number().int(), dropped: z.record(z.string(), z.number()).optional() }),
    proposals: z.array(z.object({ id: z.string(), type: z.string(), status: z.string(), payload: z.unknown() })),
    /** UUIDs inside proposal payloads that are neither the user's memories nor proposals of this batch. */
    unknownIds: z.array(z.string()),
    /** Evidence rows of this batch that cite anything other than a chunk of this source. */
    foreignEvidence: z.number().int(),
    before: counts,
    afterExtract: counts,
    afterAnswer: counts,
    answer: answerOut.nullable(),
    cleanup: z.object({ ok: z.boolean() }),
    userId: z.string(),
  }),
  z.object({
    op: z.literal("retrieve"),
    items: z.array(z.object({ type: z.enum(["version", "chunk"]), id: z.string(), memoryId: z.string().nullable(), viaGraph: z.boolean() })),
    relevant: z.array(resolvedRef),
    semantic: z.boolean(),
  }),
]);
export type EvalResult = z.infer<typeof evalResult>;

export const evalResponse = z.object({
  ok: z.literal(true),
  result: evalResult,
  usage,
  /** Server-side wall time of the case (ms). */
  serverMs: z.number(),
});
export type EvalResponse = z.infer<typeof evalResponse>;

export const evalError = z.object({ ok: z.literal(false), error: z.string() });
