import { z } from "zod";
import { normalizeForQuote } from "../evidence/validate.ts";
import { EPISTEMIC, MEMORY_KINDS, RELATIONS } from "../memory/schemas.ts";
import { cleanTitle } from "./file.ts";
import { INGEST_LIMITS } from "./limits.ts";

/**
 * Pure layer between the extraction model and the proposals table:
 *  1. the model-facing output schema (deliberately loose — structured outputs drop length
 *     constraints, and one over-long field must cost one candidate, not the whole call);
 *  2. deterministic verification: every quote must occur verbatim in the chunk it names
 *     (NFC + whitespace normalisation only, as in lib/evidence/validate.ts); candidates without a
 *     verified quote are dropped and counted, never shown as knowledge;
 *  3. payloads in exactly the shape private.apply_proposal reads;
 *  4. approval/rejection planning for one review batch, including links whose endpoints
 *     are memories that exist only as proposals in the same batch (see planApproval).
 */

// ── 1. Model output ──────────────────────────────────────────────────────────

const quoteSchema = z.object({ chunk_id: z.string(), quote: z.string() });

export const extractionSchema = z.object({
  memories: z.array(
    z.object({
      ref: z.string(),
      kind: z.enum(MEMORY_KINDS),
      title: z.string(),
      content: z.string(),
      epistemic_status: z.enum(EPISTEMIC),
      valid_from: z.string().nullable(),
      valid_to: z.string().nullable(),
      quotes: z.array(quoteSchema),
    }),
  ),
  links: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      relation_type: z.enum(RELATIONS),
      reason: z.string(),
      quote: quoteSchema,
    }),
  ),
});
export type ExtractionOutput = z.infer<typeof extractionSchema>;

// ── 2. Verification ──────────────────────────────────────────────────────────

/** A chunk as shown to the model: a short prompt-local id ("c3") mapped to the stored chunk. */
export type ChunkRef = { ref: string; id: string; content: string };
/** An existing current memory offered as a link target ("e2"). */
export type ExistingRef = { ref: string; memoryId: string; title: string };

export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type Epistemic = (typeof EPISTEMIC)[number];
export type Relation = (typeof RELATIONS)[number];

export type VerifiedQuote = { chunkId: string; quote: string };
export type VerifiedMemory = {
  key: string;
  kind: MemoryKind;
  title: string;
  content: string;
  epistemic: Epistemic;
  validFrom: string | null;
  validTo: string | null;
  quotes: VerifiedQuote[];
  /** Dates the model reported but that could not be used as-is — kept visible, never dropped silently. */
  dateNotes: DateNote[];
};
export type DateNote = { field: "valid_from" | "valid_to"; stated: string; why: "unparseable" | "not_after_start" };
/** A candidate that was not proposed, with its reason — shown to the user, never silently discarded. */
export type DroppedItem = { kind: string; title: string; reason: "no_quote" | "invalid" | "over_cap" };
export type Endpoint = { memoryKey: string } | { memoryId: string };
export type VerifiedLink = { from: Endpoint; to: Endpoint; relation: Relation; reason: string; quote: VerifiedQuote };

export type DropCounts = {
  /** Memories with no quote found verbatim in the cited chunk. */
  noQuote: number;
  /** Memories with an empty/oversized title or content. */
  invalid: number;
  /** Same kind + title already extracted (overlapping chunks or parallel calls). */
  duplicate: number;
  /** Beyond the per-source cap. */
  overCap: number;
  linksNoQuote: number;
  /** Link endpoint unknown, dropped, or a self-link. */
  linksBadEndpoint: number;
};

export type Verified = { memories: VerifiedMemory[]; links: VerifiedLink[]; dropped: DropCounts; droppedItems: DroppedItem[] };

const MIN_QUOTE = 4;
const MAX_QUOTE = 2000;
const MAX_QUOTES_PER_MEMORY = 3;
const MAX_CONTENT = 4000;

/**
 * Parses a stated date: YYYY, YYYY-MM, YYYY-MM-DD or an ISO timestamp → UTC ISO instant.
 * Impossible calendar dates (2026-02-30) and anything else → null (the date is omitted, the
 * candidate is kept: the reviewer can add it).
 */
export function parseStatedDate(raw: string | null | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})$/.exec(v))) return `${m[1]}-01-01T00:00:00.000Z`;
  if ((m = /^(\d{4})-(\d{2})$/.exec(v))) {
    const month = Number(m[2]);
    return month >= 1 && month <= 12 ? `${m[1]}-${m[2]}-01T00:00:00.000Z` : null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? d.toISOString() : null;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

/** A quote is kept only if, after normalisation, it is a substring of the chunk it cites. */
export function verifyQuote(chunks: Map<string, ChunkRef>, chunkRef: string, quote: string): VerifiedQuote | null {
  const chunk = chunks.get(chunkRef.trim());
  if (!chunk) return null;
  const q = normalizeForQuote(quote);
  if (q.length < MIN_QUOTE || q.length > MAX_QUOTE) return null;
  return normalizeForQuote(chunk.content).includes(q) ? { chunkId: chunk.id, quote: q } : null;
}

const titleKey = (kind: string, title: string) => `${kind}|${normalizeForQuote(title).toLocaleLowerCase()}`;

const emptyDrops = (): DropCounts => ({ noQuote: 0, invalid: 0, duplicate: 0, overCap: 0, linksNoQuote: 0, linksBadEndpoint: 0 });

/**
 * Verifies the outputs of one or more extraction calls over the same source.
 * `calls[i].chunks` are exactly the chunks call i was shown: a quote may only cite those.
 */
export function verifyExtraction(calls: { output: ExtractionOutput; chunks: ChunkRef[] }[], existing: ExistingRef[], now: string = new Date().toISOString()): Verified {
  const dropped = emptyDrops();
  const droppedItems: DroppedItem[] = [];
  const note = (kind: string, rawTitle: string, reason: DroppedItem["reason"]) => {
    if (droppedItems.length < 30) droppedItems.push({ kind, title: (cleanTitle(rawTitle) || rawTitle.trim()).slice(0, 160), reason });
  };
  const memories: VerifiedMemory[] = [];
  const byTitle = new Map<string, VerifiedMemory>();
  const refToKey = new Map<string, string>(); // `${call}:${ref}` → kept memory key
  const existingByRef = new Map(existing.map((e) => [e.ref.trim(), e.memoryId]));

  calls.forEach(({ output, chunks }, ci) => {
    const chunkMap = new Map(chunks.map((c) => [c.ref, c]));
    for (const m of output.memories) {
      const title = cleanTitle(m.title);
      const content = m.content.trim();
      if (!title || !content || content.length > MAX_CONTENT) {
        dropped.invalid++;
        note(m.kind, m.title ?? "", "invalid");
        continue;
      }
      const quotes: VerifiedQuote[] = [];
      for (const q of m.quotes) {
        const v = verifyQuote(chunkMap, q.chunk_id, q.quote);
        if (v && !quotes.some((x) => x.chunkId === v.chunkId && x.quote === v.quote)) quotes.push(v);
      }
      if (quotes.length === 0) {
        dropped.noQuote++;
        note(m.kind, title, "no_quote");
        continue;
      }
      const tk = titleKey(m.kind, title);
      const dup = byTitle.get(tk);
      if (dup) {
        dropped.duplicate++;
        for (const q of quotes) if (dup.quotes.length < MAX_QUOTES_PER_MEMORY && !dup.quotes.some((x) => x.quote === q.quote)) dup.quotes.push(q);
        refToKey.set(`${ci}:${m.ref.trim()}`, dup.key);
        continue;
      }
      if (memories.length >= INGEST_LIMITS.maxMemories) {
        dropped.overCap++;
        note(m.kind, title, "over_cap");
        continue;
      }
      const dateNotes: DateNote[] = [];
      const validFrom = parseStatedDate(m.valid_from);
      let validTo = parseStatedDate(m.valid_to);
      if (m.valid_from?.trim() && !validFrom) dateNotes.push({ field: "valid_from", stated: m.valid_from.trim().slice(0, 40), why: "unparseable" });
      if (m.valid_to?.trim() && !validTo) dateNotes.push({ field: "valid_to", stated: m.valid_to.trim().slice(0, 40), why: "unparseable" });
      // valid_from defaults to the approval time in the database, so an end that is not after the
      // (stated or default) start would make the proposal unapplicable — and fail its whole batch.
      // The stated date is kept on the proposal (dateNotes) and shown in review, not discarded.
      if (validTo && validTo <= (validFrom ?? now)) {
        dateNotes.push({ field: "valid_to", stated: m.valid_to!.trim().slice(0, 40), why: "not_after_start" });
        validTo = null;
      }
      const mem: VerifiedMemory = {
        key: `m${memories.length + 1}`,
        kind: m.kind,
        title,
        content,
        epistemic: m.epistemic_status,
        validFrom,
        validTo,
        quotes: quotes.slice(0, MAX_QUOTES_PER_MEMORY),
        dateNotes,
      };
      memories.push(mem);
      byTitle.set(tk, mem);
      refToKey.set(`${ci}:${m.ref.trim()}`, mem.key);
    }
  });

  const links: VerifiedLink[] = [];
  const seen = new Set<string>();
  calls.forEach(({ output, chunks }, ci) => {
    const chunkMap = new Map(chunks.map((c) => [c.ref, c]));
    const resolve = (ref: string): Endpoint | null => {
      const r = ref.trim();
      const key = refToKey.get(`${ci}:${r}`);
      if (key) return { memoryKey: key };
      const id = existingByRef.get(r);
      return id ? { memoryId: id } : null;
    };
    for (const l of output.links) {
      const from = resolve(l.from);
      const to = resolve(l.to);
      const reason = cleanTitle(l.reason, 1000);
      const id = (e: Endpoint) => ("memoryKey" in e ? e.memoryKey : e.memoryId);
      if (!from || !to || id(from) === id(to) || !reason) {
        dropped.linksBadEndpoint++;
        continue;
      }
      const quote = verifyQuote(chunkMap, l.quote.chunk_id, l.quote.quote);
      if (!quote) {
        dropped.linksNoQuote++;
        continue;
      }
      const k = `${id(from)}|${id(to)}|${l.relation_type}`;
      if (seen.has(k)) continue;
      if (links.length >= INGEST_LIMITS.maxLinks) {
        dropped.overCap++;
        continue;
      }
      seen.add(k);
      links.push({ from, to, relation: l.relation_type, reason, quote });
    }
  });
  return { memories, links, dropped, droppedItems };
}

// ── 3. Payloads (the shapes private.apply_proposal reads) ────────────────────

export type MemoryPayload = {
  kind: MemoryKind;
  title: string;
  content: string;
  valid_from: string | null;
  valid_to: string | null;
  epistemic_status: Epistemic;
  reason: string | null;
  source_id: string;
  /** Stated dates that were not used (apply_proposal ignores this key; the review screen shows it). */
  stated_dates?: DateNote[];
};

/**
 * Link payload. When an endpoint is a memory proposed in the same batch, its *_memory_id is null
 * and *_proposal_id names that proposal; the server fills the id in after the memory proposal is
 * approved (resolveLinkPayload). apply_proposal ignores the extra keys, and a link applied with a
 * null endpoint fails inside the database — it can never be applied half-resolved.
 */
export type LinkPayload = {
  from_memory_id: string | null;
  to_memory_id: string | null;
  from_proposal_id: string | null;
  to_proposal_id: string | null;
  relation_type: Relation;
  reason: string;
  classification: "extracted";
  valid_from: null;
  valid_to: null;
};

export function memoryPayload(m: VerifiedMemory, sourceId: string): MemoryPayload {
  return {
    kind: m.kind,
    title: m.title,
    content: m.content,
    valid_from: m.validFrom,
    valid_to: m.validTo,
    epistemic_status: m.epistemic,
    reason: null,
    source_id: sourceId,
    ...(m.dateNotes.length ? { stated_dates: m.dateNotes } : {}),
  };
}

export function linkPayload(l: VerifiedLink, proposalIdByKey: Map<string, string>): LinkPayload | null {
  const side = (e: Endpoint) => {
    if ("memoryId" in e) return { memory: e.memoryId, proposal: null };
    const p = proposalIdByKey.get(e.memoryKey);
    return p ? { memory: null, proposal: p } : null;
  };
  const from = side(l.from);
  const to = side(l.to);
  if (!from || !to) return null;
  return {
    from_memory_id: from.memory,
    to_memory_id: to.memory,
    from_proposal_id: from.proposal,
    to_proposal_id: to.proposal,
    relation_type: l.relation,
    reason: l.reason,
    classification: "extracted",
    valid_from: null,
    valid_to: null,
  };
}

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);

/** Proposal ids this link waits for (memories proposed in the same batch). */
export function linkDependencies(payload: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (!str(payload.from_memory_id) && str(payload.from_proposal_id)) out.push(payload.from_proposal_id as string);
  if (!str(payload.to_memory_id) && str(payload.to_proposal_id)) out.push(payload.to_proposal_id as string);
  return out;
}

/** Fills in endpoints from approved memory proposals; null when an endpoint is not (yet) a memory. */
export function resolveLinkPayload(payload: Record<string, unknown>, memoryIdByProposal: Map<string, string>): Record<string, unknown> | null {
  const pick = (memoryKey: "from_memory_id" | "to_memory_id", proposalKey: "from_proposal_id" | "to_proposal_id") =>
    str(payload[memoryKey]) ?? (str(payload[proposalKey]) ? memoryIdByProposal.get(payload[proposalKey] as string) ?? null : null);
  const from = pick("from_memory_id", "from_proposal_id");
  const to = pick("to_memory_id", "to_proposal_id");
  if (!from || !to || from === to) return null;
  return { ...payload, from_memory_id: from, to_memory_id: to };
}

// ── 4. Review: edits, approval and rejection plans ───────────────────────────

const optionalDate = z.preprocess(
  (v) => (v === "" || v === undefined ? null : v),
  z.union([z.null(), z.string().transform((v, ctx) => parseStatedDate(v) ?? (ctx.addIssue({ code: "custom", message: "invalid date" }), z.NEVER))]),
);

/** Inline edits a reviewer may make to a memory proposal. Validated before approval. */
export const memoryEditSchema = z
  .object({
    kind: z.enum(MEMORY_KINDS),
    title: z.string().trim().min(1).max(300),
    content: z.string().trim().min(1).max(20_000),
    epistemic_status: z.enum(EPISTEMIC),
    valid_from: optionalDate,
    valid_to: optionalDate,
  })
  .refine((v) => !v.valid_from || !v.valid_to || v.valid_to > v.valid_from, { message: "valid_to must be after valid_from", path: ["valid_to"] });

/** What a reviewer may change in a proposed version: its words. Which memory, when and why stay as proposed. */
const versionEditSchema = z.object({ title: z.string().trim().min(1).max(300), content: z.string().trim().min(1).max(20_000), change_type: z.enum(["update", "correct"]).optional() });

/**
 * An imported change may be read two ways: the world changed, or the record was wrong. Each
 * reading carries its own dates in the proposal; the owner picks, and only an offered reading is accepted.
 */
function readAs(payload: Record<string, unknown>, type: "update" | "correct" | undefined): Record<string, unknown> | null {
  if (!type || type === payload.change_type) return payload;
  const dates = payload[`as_${type}`];
  if (!dates || typeof dates !== "object") return null;
  const { valid_from, valid_to } = dates as Record<string, unknown>;
  return { ...payload, change_type: type, valid_from, valid_to };
}

export type ProposalLite = {
  id: string;
  type: string;
  status: "pending" | "approved" | "rejected";
  payload: Record<string, unknown>;
  redacted: boolean;
};

export type ApprovalPlan = {
  /** One atomic approve_batch(p_only) call: unedited memories + links between existing memories. */
  batch: string[];
  /** approve_proposal(id, payload) per item: memories the reviewer edited. */
  edited: { id: string; payload: Record<string, unknown> }[];
  /** Links waiting for memory proposals of this batch; resolved and applied after the memories. */
  deferredLinks: string[];
  skipped: { id: string; reason: "not_pending" | "redacted" | "unsupported" | "endpoint_not_selected" | "invalid_edit" | "invalid_period" }[];
};

const EDIT_KEYS = ["kind", "title", "content", "epistemic_status", "valid_from", "valid_to"] as const;

/** Merges validated edits into the original payload; null when nothing changed. */
export function editedPayload(original: Record<string, unknown>, edit: z.output<typeof memoryEditSchema>): Record<string, unknown> | null {
  const next: Record<string, unknown> = { ...original };
  let changed = false;
  for (const k of EDIT_KEYS) {
    const before = original[k] ?? null;
    const after = edit[k] ?? null;
    if (before !== after) changed = true;
    next[k] = after;
  }
  return changed ? next : null;
}

/**
 * Plans one "Approve selected" action. Memories go first (one atomic approve_batch for unedited
 * items, then one approve_proposal per edited item); links whose endpoint is a memory proposal are
 * deferred until that proposal is approved, then applied with resolved ids. A link whose endpoint
 * proposal is neither selected now nor approved before is skipped and stays pending.
 */
/** Would this memory payload be rejected by the database's interval check (end not after start)? */
export function invalidPeriod(payload: Record<string, unknown>, now: string): boolean {
  const from = typeof payload.valid_from === "string" ? payload.valid_from : null;
  const to = typeof payload.valid_to === "string" ? payload.valid_to : null;
  if (!to) return false;
  const start = from ?? now;
  return Date.parse(to) <= Date.parse(start);
}

export function planApproval(proposals: ProposalLite[], selected: string[], edits: Record<string, unknown>, now: string = new Date().toISOString()): ApprovalPlan {
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const chosen = new Set(selected);
  const plan: ApprovalPlan = { batch: [], edited: [], deferredLinks: [], skipped: [] };
  const willBeMemory = (id: string) => {
    const p = byId.get(id);
    return Boolean(p && p.type === "memory" && !p.redacted && (p.status === "approved" || (p.status === "pending" && chosen.has(id))));
  };

  for (const id of chosen) {
    const p = byId.get(id);
    if (!p || p.status !== "pending") {
      plan.skipped.push({ id, reason: "not_pending" });
      continue;
    }
    if (p.redacted) {
      plan.skipped.push({ id, reason: "redacted" });
      continue;
    }
    if (p.type === "memory") {
      const raw = edits[id];
      if (raw === undefined) {
        // One unapplicable item must not fail the whole atomic batch: skip it, the reviewer can edit its dates.
        if (invalidPeriod(p.payload, now)) plan.skipped.push({ id, reason: "invalid_period" });
        else plan.batch.push(id);
        continue;
      }
      const parsed = memoryEditSchema.safeParse(raw);
      if (!parsed.success) {
        plan.skipped.push({ id, reason: "invalid_edit" });
        continue;
      }
      const next = editedPayload(p.payload, parsed.data);
      const effective = next ?? p.payload;
      if (invalidPeriod(effective, now)) plan.skipped.push({ id, reason: "invalid_period" });
      else if (next) plan.edited.push({ id, payload: next });
      else plan.batch.push(id);
    } else if (p.type === "link") {
      const deps = linkDependencies(p.payload);
      if (deps.length === 0) plan.batch.push(id);
      else if (deps.every(willBeMemory)) plan.deferredLinks.push(id);
      else plan.skipped.push({ id, reason: "endpoint_not_selected" });
    } else if (p.type === "merge") {
      // Dream merge proposals (keep_memory_id, merge_memory_id, reason): applied as-is, never edited.
      plan.batch.push(id);
    } else if (p.type === "version" || p.type === "retraction") {
      // Answers to blind-spot questions: a new version of an existing memory, or its withdrawal.
      if (invalidPeriod(p.payload, now)) plan.skipped.push({ id, reason: "invalid_period" });
      else if (edits[id] === undefined || p.type === "retraction") plan.batch.push(id);
      else {
        const parsed = versionEditSchema.safeParse(edits[id]);
        const base = parsed.success ? readAs(p.payload, parsed.data.change_type) : null;
        if (!parsed.success || !base || invalidPeriod(base, now)) plan.skipped.push({ id, reason: "invalid_edit" });
        else if (base === p.payload && parsed.data.title === p.payload.title && parsed.data.content === p.payload.content) plan.batch.push(id);
        else plan.edited.push({ id, payload: { ...base, title: parsed.data.title, content: parsed.data.content } });
      }
    } else {
      plan.skipped.push({ id, reason: "unsupported" });
    }
  }
  return plan;
}

/**
 * Rejecting a memory proposal also rejects pending links that depend on it (they could never
 * be applied). Returns the pending ids to pass to reject_batch(p_only).
 */
export function planRejection(proposals: ProposalLite[], ids: string[]): string[] {
  const pending = new Map(proposals.filter((p) => p.status === "pending").map((p) => [p.id, p]));
  const rejectedBefore = new Set(proposals.filter((p) => p.status === "rejected").map((p) => p.id));
  const out = new Set(ids.filter((id) => pending.has(id)));
  for (const p of pending.values()) {
    if (p.type === "link" && linkDependencies(p.payload).some((d) => out.has(d) || rejectedBefore.has(d))) out.add(p.id);
  }
  return [...out];
}
