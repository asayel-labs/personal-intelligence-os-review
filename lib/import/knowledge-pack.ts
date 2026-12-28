import { z } from "zod";
import { EPISTEMIC, MEMORY_KINDS, RELATIONS } from "../memory/schemas.ts";
import { maskSecrets, sensitiveKinds, type Sensitive } from "../ingest/chatgpt.ts";
import { normalizeText } from "../ingest/file.ts";

/**
 * Knowledge pack: knowledge the owner has already reviewed and approved, written in a
 * structured JSON format and imported without any model call (zero tokens). Pure module: the same
 * parser runs in the browser for the preview and on the server before anything is written.
 *
 * What a pack keeps, per item: source(s), information date (valid_from / valid_to), approval date,
 * kind, approval status, epistemic basis (self-description = fact, approved inference = inference),
 * relations, tensions and the item's earlier states (history, oldest first).
 *
 * Rules enforced here:
 * - A pack whose status is "draft" never writes directly: every item becomes a proposal for review.
 * - Items marked "needs_review" become proposals in one review batch; approved items in an
 *   approved pack are written by the owner's import action.
 * - Secret-looking strings are masked; other sensitive patterns are reported in the preview.
 * - The stored source is a deterministic rendering of the pack, so evidence quotes are verbatim.
 */

export const PACK_FORMAT = "pios-knowledge-pack";
export const PACK_LIMITS = {
  /** JSON text accepted, in characters (Server Action bodies are capped at 1 MB). */
  jsonChars: 900_000,
  items: 300,
  historyPerItem: 10,
  links: 600,
  tensions: 100,
  sources: 50,
} as const;

const REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ref = z.string().trim().regex(REF, "ref: letters, digits, . _ - (≤ 64)");
const text = (max: number) => z.string().trim().min(1).max(max);
const opt = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === "" || v === null ? undefined : v), s.optional());

/** YYYY-MM-DD or a full ISO timestamp; real calendar dates only. Returned as an ISO instant (UTC). */
function toInstant(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(v)) return null;
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return null;
  if (v.length === 10 && d.toISOString().slice(0, 10) !== v) return null;
  return d.toISOString();
}
const date = z
  .string()
  .trim()
  .transform((v, c) => {
    const i = toInstant(v);
    if (!i) {
      c.addIssue({ code: "custom", message: "invalid date" });
      return z.NEVER;
    }
    return i;
  });

const STATUS = ["approved", "needs_review"] as const;

const sourceSchema = z.object({
  ref,
  title: text(300),
  kind: opt(z.enum(["questionnaire", "cv", "website", "linkedin", "chat", "document", "other"])),
  date: opt(date),
  url: opt(z.string().trim().url().max(500)),
});

const historySchema = z.object({
  title: opt(text(300)),
  content: text(20_000),
  valid_from: date,
  valid_to: opt(date),
  epistemic: opt(z.enum(EPISTEMIC)),
  /** "update" = the world changed; "correct" = the earlier record was wrong. Applies to the NEXT state. */
  change: opt(z.enum(["update", "correct"])),
  reason: opt(text(1000)),
});

const itemSchema = z.object({
  ref,
  kind: z.enum(MEMORY_KINDS),
  title: text(300),
  content: text(20_000),
  epistemic: z.enum(EPISTEMIC).default("fact"),
  status: z.enum(STATUS).default("approved"),
  valid_from: opt(date),
  valid_to: opt(date),
  approved_at: opt(date),
  sources: z.array(ref).max(10).default([]),
  /** Why the item needs review, or any note the owner wants kept with it. */
  note: opt(text(1000)),
  /** Change that led to the current state (from the last history entry). */
  change: opt(z.enum(["update", "correct"])),
  reason: opt(text(1000)),
  history: z.array(historySchema).max(PACK_LIMITS.historyPerItem).default([]),
});

const linkSchema = z.object({
  from: ref,
  to: ref,
  relation: z.enum(RELATIONS),
  reason: text(1000),
  /** An approved inference about the relation, not a statement of fact (or of cause). */
  inferred: z.boolean().default(false),
  valid_from: opt(date),
});

const tensionSchema = z.object({
  a: ref,
  b: ref,
  explanation: text(1800),
  kind: z.enum(["goal_tension", "logical", "temporal", "decision"]).default("goal_tension"),
  inferred: z.boolean().default(true),
});

const packSchema = z.object({
  format: z.literal(PACK_FORMAT),
  version: z.literal(1),
  title: text(200),
  status: z.enum(["approved", "draft"]),
  approved_at: opt(date),
  /** Default valid_from for items without their own date (when the information was stated). */
  information_date: opt(date),
  language: opt(z.string().trim().max(10)),
  sources: z.array(sourceSchema).max(PACK_LIMITS.sources).default([]),
  items: z.array(itemSchema).min(1).max(PACK_LIMITS.items),
  links: z.array(linkSchema).max(PACK_LIMITS.links).default([]),
  tensions: z.array(tensionSchema).max(PACK_LIMITS.tensions).default([]),
});

export type RawPack = z.infer<typeof packSchema>;
export type PackItem = RawPack["items"][number] & {
  /** Written directly by the import action (false = proposal for review). */
  direct: boolean;
  /** valid_from actually used for the current state. */
  from: string;
  approvedAt: string | null;
};
export type PackLink = RawPack["links"][number] & { mode: "direct" | "proposal" };
export type PackTension = RawPack["tensions"][number] & { mode: "direct" | "deferred" };
export type Pack = Omit<RawPack, "items" | "links" | "tensions"> & {
  items: PackItem[];
  links: PackLink[];
  tensions: PackTension[];
  /** Secrets masked during parsing (count of fields changed). */
  masked: number;
  sensitive: Sensitive[];
};

export type PackIssue = { path: string; message: string };
export type ParsePackResult = { ok: true; pack: Pack; warnings: PackIssue[] } | { ok: false; errors: PackIssue[] };

const pathOf = (p: readonly PropertyKey[]) => p.map(String).join(".") || "(root)";

/** Masks secrets in every free-text field; returns how many fields changed. */
function maskAll(raw: RawPack): number {
  let n = 0;
  const m = (s: string) => {
    const r = maskSecrets(s);
    if (r.masked) n++;
    return r.text;
  };
  const mo = (s: string | undefined) => (s === undefined ? s : m(s));
  raw.title = m(raw.title);
  for (const it of raw.items) {
    it.title = m(it.title);
    it.content = m(it.content);
    it.note = mo(it.note);
    it.reason = mo(it.reason);
    for (const h of it.history) {
      h.title = mo(h.title);
      h.content = m(h.content);
      h.reason = mo(h.reason);
    }
  }
  for (const l of raw.links) l.reason = m(l.reason);
  for (const t of raw.tensions) t.explanation = m(t.explanation);
  return n;
}

/** Parses and validates a pack. Never throws. */
export function parsePack(json: string): ParsePackResult {
  if (json.length > PACK_LIMITS.jsonChars) return { ok: false, errors: [{ path: "(root)", message: "too_large" }] };
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, errors: [{ path: "(root)", message: "not_json" }] };
  }
  const parsed = packSchema.safeParse(data);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.slice(0, 50).map((i) => ({ path: pathOf(i.path), message: i.message })) };
  }
  const raw = parsed.data;
  const masked = maskAll(raw);
  const errors: PackIssue[] = [];
  const warnings: PackIssue[] = [];

  if (raw.status === "approved" && !raw.approved_at) errors.push({ path: "approved_at", message: "an approved pack needs approved_at" });
  if (raw.status === "draft") warnings.push({ path: "status", message: "draft: every item becomes a proposal for review" });

  const sourceRefs = new Set<string>();
  raw.sources.forEach((s, i) => {
    if (sourceRefs.has(s.ref)) errors.push({ path: `sources.${i}.ref`, message: `duplicate source ref "${s.ref}"` });
    sourceRefs.add(s.ref);
  });

  const byRef = new Map<string, PackItem>();
  const items: PackItem[] = raw.items.map((it, i) => {
    const p = `items.${i}`;
    if (byRef.has(it.ref)) errors.push({ path: `${p}.ref`, message: `duplicate item ref "${it.ref}"` });
    for (const s of it.sources) if (!sourceRefs.has(s)) errors.push({ path: `${p}.sources`, message: `unknown source "${s}"` });
    const from = it.valid_from ?? raw.information_date ?? raw.approved_at ?? null;
    if (!from) errors.push({ path: `${p}.valid_from`, message: "no date: set valid_from or the pack's information_date" });
    if (from && it.valid_to && it.valid_to <= from) errors.push({ path: `${p}.valid_to`, message: "valid_to must be after valid_from" });
    let prev = null as string | null;
    it.history.forEach((h, j) => {
      if (h.valid_to && h.valid_to <= h.valid_from) errors.push({ path: `${p}.history.${j}.valid_to`, message: "valid_to must be after valid_from" });
      if (prev && h.valid_from <= prev) errors.push({ path: `${p}.history.${j}.valid_from`, message: "history must be oldest first, with increasing dates" });
      prev = h.valid_from;
    });
    if (prev && from && from <= prev) errors.push({ path: `${p}.valid_from`, message: "the current state must start after its history" });
    const direct = raw.status === "approved" && it.status === "approved";
    const approvedAt = it.approved_at ?? raw.approved_at ?? null;
    const item: PackItem = { ...it, direct, from: from ?? "", approvedAt };
    byRef.set(it.ref, item);
    return item;
  });

  const links: PackLink[] = raw.links.map((l, i) => {
    const a = byRef.get(l.from);
    const b = byRef.get(l.to);
    if (!a) errors.push({ path: `links.${i}.from`, message: `unknown item "${l.from}"` });
    if (!b) errors.push({ path: `links.${i}.to`, message: `unknown item "${l.to}"` });
    if (l.from === l.to) errors.push({ path: `links.${i}`, message: "an item cannot link to itself" });
    return { ...l, mode: a?.direct && b?.direct ? "direct" : "proposal" };
  });

  const tensions: PackTension[] = raw.tensions.map((t, i) => {
    const a = byRef.get(t.a);
    const b = byRef.get(t.b);
    if (!a) errors.push({ path: `tensions.${i}.a`, message: `unknown item "${t.a}"` });
    if (!b) errors.push({ path: `tensions.${i}.b`, message: `unknown item "${t.b}"` });
    if (t.a === t.b) errors.push({ path: `tensions.${i}`, message: "a tension needs two different items" });
    const mode = a?.direct && b?.direct ? "direct" : "deferred";
    if (mode === "deferred" && a && b) warnings.push({ path: `tensions.${i}`, message: "flagged only after both items are approved (import the pack again then)" });
    return { ...t, mode };
  });

  if (errors.length) return { ok: false, errors: errors.slice(0, 50) };

  const allText = [raw.title, ...items.flatMap((it) => [it.title, it.content, ...it.history.map((h) => h.content)])].join("\n");
  const sensitive = sensitiveKinds(allText);
  if (masked) sensitive.push("secret");
  return { ok: true, pack: { ...raw, items, links, tensions, masked, sensitive }, warnings };
}

// ── Deterministic source text ────────────────────────────────────────────────

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "—");
export const BASIS: Partial<Record<(typeof EPISTEMIC)[number], string>> = {
  fact: "stated by the owner",
  inference: "approved inference (not a stated fact)",
  belief: "belief",
  assumption: "assumption",
  plan: "plan",
  decision: "decision",
  question: "open question",
};

/** The text stored as the pack's source (normalised exactly as intake normalises text). */
export function renderPack(p: Pack): string {
  const out: string[] = [];
  out.push(`Knowledge pack: ${p.title}`);
  out.push(
    `Format: ${PACK_FORMAT} v1 · pack status: ${p.status} · approved: ${day(p.approved_at)} · information date: ${day(p.information_date)}`,
  );
  out.push(
    p.status === "draft"
      ? "Draft pack: nothing in it is approved; every item is a proposal for the owner's review."
      : "Approved by the owner. Items marked \"needs review\" are proposals; inferences are labelled as such.",
  );
  if (p.sources.length) {
    out.push("", "Sources:");
    for (const s of p.sources) out.push(`- ${s.ref}: ${s.title}${s.kind ? ` (${s.kind})` : ""}${s.date ? ` · ${day(s.date)}` : ""}${s.url ? ` · ${s.url}` : ""}`);
  }
  for (const it of p.items) {
    out.push("");
    out.push(
      `[${it.ref}] ${it.kind} · ${BASIS[it.epistemic] ?? it.epistemic} · ${it.direct ? `approved ${day(it.approvedAt)}` : "needs review"} · valid ${day(it.from)} → ${day(it.valid_to)}${it.sources.length ? ` · sources: ${it.sources.join(", ")}` : ""}`,
    );
    out.push(`Title: ${it.title}`);
    out.push("");
    out.push(it.content);
    if (it.note) out.push("", `Note: ${it.note}`);
    it.history.forEach((h, j) => {
      out.push("");
      out.push(`Earlier state ${j + 1}/${it.history.length} of [${it.ref}] · valid ${day(h.valid_from)} → ${day(h.valid_to)}${h.title ? ` · ${h.title}` : ""}`);
      out.push("");
      out.push(h.content);
      if (h.reason) out.push("", `Reason: ${h.reason}`);
    });
  }
  if (p.links.length) {
    out.push("", "Relations:");
    for (const l of p.links) out.push(`- [${l.from}] ${l.relation} [${l.to}]${l.inferred ? " (approved inference, not a cause)" : ""}: ${l.reason}`);
  }
  if (p.tensions.length) {
    out.push("", "Tensions:");
    for (const t of p.tensions) out.push(`- [${t.a}] ↔ [${t.b}] (${t.kind}${t.inferred ? ", approved inference, not a confirmed contradiction" : ""}): ${t.explanation}`);
  }
  return normalizeText(out.join("\n"));
}

// ── Write planning helpers ───────────────────────────────────────────────────

/** One stored state of an item: history entries (oldest first), then the current state. */
export type PackState = {
  n: number;
  total: number;
  title: string;
  content: string;
  epistemic: (typeof EPISTEMIC)[number];
  validFrom: string;
  validTo?: string;
  change: "create" | "update" | "correct";
  reason: string;
};

export function marker(ref: string, n: number, total: number): string {
  return `(item ${ref}, version ${n}/${total})`;
}
const MARKER = /\(item ([A-Za-z0-9._-]{1,64}), version (\d+)\/(\d+)\)/;
export function readMarker(reason: string | null | undefined): { ref: string; n: number; total: number } | null {
  const m = reason ? MARKER.exec(reason) : null;
  return m ? { ref: m[1], n: Number(m[2]), total: Number(m[3]) } : null;
}

/** change_reason for each stored state: human-readable provenance plus a resumable marker. */
export function statesOf(p: Pack, it: PackItem): PackState[] {
  const total = it.history.length + 1;
  const basis = BASIS[it.epistemic] ?? it.epistemic;
  const approval = it.direct ? `approved by the owner on ${day(it.approvedAt)}` : "marked for review by the owner";
  const head = (n: number) => `Imported from knowledge pack "${p.title}" ${marker(it.ref, n, total)}; ${approval}`;
  const states: PackState[] = it.history.map((h, j) => ({
    n: j + 1,
    total,
    title: h.title ?? it.title,
    content: h.content,
    epistemic: h.epistemic ?? it.epistemic,
    validFrom: h.valid_from,
    validTo: h.valid_to,
    change: j === 0 ? "create" : (it.history[j - 1].change ?? "update"),
    reason: `${head(j + 1)}; earlier state${h.reason ? `. ${h.reason}` : ""}`.slice(0, 1000),
  }));
  states.push({
    n: total,
    total,
    title: it.title,
    content: it.content,
    epistemic: it.epistemic,
    validFrom: it.from,
    validTo: it.valid_to,
    change: total === 1 ? "create" : (it.history[total - 2].change ?? it.change ?? "update"),
    reason: `${head(total)}; ${basis}${it.reason ? `. ${it.reason}` : ""}${it.note ? `. Note: ${it.note}` : ""}`.slice(0, 1000),
  });
  return states;
}

/**
 * A verbatim quote of `content` inside one of the chunks (evidence must quote stored text exactly).
 * Tries the whole content (≤ 2000 chars), then shorter prefixes; null when no chunk holds it.
 */
export function findQuote(chunks: { id: string; content: string }[], content: string): { chunkId: string; quote: string } | null {
  const c = normalizeText(content);
  const tries = [c.slice(0, 2000), c.slice(0, 600), c.slice(0, 200), c.slice(0, 80)].map((s) => s.trim()).filter((s) => s.length > 0);
  for (const q of [...new Set(tries)]) {
    const hit = chunks.find((ch) => ch.content.includes(q));
    if (hit) return { chunkId: hit.id, quote: q };
  }
  return null;
}

export type PackSummary = {
  direct: number;
  review: number;
  versions: number;
  links: { direct: number; proposal: number };
  tensions: { direct: number; deferred: number };
  byKind: Record<string, number>;
  inferences: number;
};

export function summarize(p: Pack): PackSummary {
  const byKind: Record<string, number> = {};
  for (const it of p.items) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;
  return {
    direct: p.items.filter((i) => i.direct).length,
    review: p.items.filter((i) => !i.direct).length,
    versions: p.items.filter((i) => i.direct).reduce((s, i) => s + i.history.length + 1, 0),
    links: { direct: p.links.filter((l) => l.mode === "direct").length, proposal: p.links.filter((l) => l.mode === "proposal").length },
    tensions: { direct: p.tensions.filter((t) => t.mode === "direct").length, deferred: p.tensions.filter((t) => t.mode === "deferred").length },
    byKind,
    inferences: p.items.filter((i) => i.epistemic === "inference").length + p.links.filter((l) => l.inferred).length,
  };
}
