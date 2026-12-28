import { z } from "zod";

export const MEMORY_KINDS = ["person", "project", "skill", "goal", "decision", "idea", "document", "fact", "belief", "plan", "memory", "interest", "preference", "lesson"] as const;
export const EPISTEMIC = ["fact", "belief", "plan", "decision", "assumption", "question", "inference"] as const;
export const RELATIONS = [
  "relates_to", "supports", "contradicts", "depends_on", "part_of", "involves", "requires_skill",
  "advances_goal", "decided_by", "derived_from", "inspired_by", "supersedes",
] as const;

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
// <input type="date"> gives YYYY-MM-DD; full ISO timestamps are accepted too. Stored as UTC instants.
// Calendar dates are checked by round trip, so "2026-02-30" is rejected instead of rolling over.
function isRealInstant(v: string) {
  if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(v)) return false;
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return false;
  return v.length === 10 ? d.toISOString().slice(0, 10) === v : d.toISOString().slice(0, 10) === v.slice(0, 10) || /[+-]\d{2}:?\d{2}$/.test(v);
}
const instant = z
  .string()
  .trim()
  .refine(isRealInstant, "invalid date")
  .transform((v) => new Date(v.length === 10 ? `${v}T00:00:00Z` : v).toISOString());
const optionalInstant = z.preprocess((v) => (v === "" || v == null ? undefined : v), instant.optional());

const periodOk = (v: { validFrom?: string; validTo?: string }) => !v.validFrom || !v.validTo || v.validTo > v.validFrom;
const periodMsg = { message: "valid_to must be after valid_from", path: ["validTo"] };

export const createMemorySchema = z
  .object({
    kind: z.enum(MEMORY_KINDS),
    title: text(300),
    content: text(20_000),
    epistemic: z.enum(EPISTEMIC).default("fact"),
    reason: z.preprocess((v) => (v === "" ? undefined : v), text(1000).optional()),
    validFrom: optionalInstant,
    validTo: optionalInstant,
  })
  .refine(periodOk, periodMsg);

/** update = the world changed · correct = the record was wrong · retract = withdraw. */
export const recordChangeSchema = z
  .object({
    memoryId: uuid,
    changeType: z.enum(["update", "correct", "retract"]),
    title: z.preprocess((v) => (v === "" ? undefined : v), text(300).optional()),
    content: z.preprocess((v) => (v === "" ? undefined : v), text(20_000).optional()),
    reason: text(1000),
    validFrom: instant,
    validTo: optionalInstant,
    epistemic: z.preprocess((v) => (v === "" ? undefined : v), z.enum(EPISTEMIC).optional()),
    expectedVersion: z.coerce.number().int().positive().optional(),
  })
  .refine((v) => !v.validTo || v.validTo > v.validFrom, { message: "valid_to must be after valid_from", path: ["validTo"] })
  .refine((v) => v.changeType === "retract" || (v.title && v.content), { message: "title and content are required", path: ["content"] });

export const linkSchema = z
  .object({ from: uuid, to: uuid, relation: z.enum(RELATIONS), reason: text(1000), validFrom: optionalInstant, validTo: optionalInstant })
  .refine(periodOk, periodMsg)
  .refine((v) => v.from !== v.to, { message: "a memory cannot link to itself", path: ["to"] });

export const idSchema = z.object({ id: uuid });

// ── Conflicts (detections, never authoritative) ─────────────────
export const CONFLICT_RELATIONS = ["contradicts", "duplicates", "refines"] as const;

/** Manual "flag a conflict" from a memory page (detected_by = 'user'). */
export const flagConflictSchema = z
  .object({
    versionA: uuid,
    versionB: uuid,
    relation: z.enum(CONFLICT_RELATIONS),
    /** Kind of a contradiction; set by the judge, absent for user flags and other relations. */
    kind: z.enum(["logical", "temporal", "decision", "goal_tension"]).nullable().optional(),
    explanation: text(2000),
  })
  .refine((v) => v.versionA !== v.versionB, { message: "a version cannot conflict with itself", path: ["versionB"] })
  .refine((v) => !v.kind || v.relation === "contradicts", { message: "only a contradiction has a kind", path: ["kind"] });

/** Resolving is always a user action with a written resolution. */
export const resolveConflictSchema = z.object({
  id: uuid,
  status: z.enum(["resolved", "dismissed"]),
  resolution: text(1000),
});

// ── URL parameters of the Evolution screens (untrusted: invalid values fall back) ──
export const FEED_TYPES = ["create", "update", "correct", "retract", "merge"] as const;
export const feedQuerySchema = z.object({
  type: z.enum(FEED_TYPES).optional().catch(undefined),
  before: z.preprocess((v) => (v === "" ? undefined : v), z.string().datetime({ offset: true }).optional()).catch(undefined),
});

/** Version numbers selected for the version diff (?a=2&b=3). */
export const versionPairSchema = z.object({
  a: z.coerce.number().int().positive().max(100_000).optional().catch(undefined),
  b: z.coerce.number().int().positive().max(100_000).optional().catch(undefined),
});

/** As-of query parameters from the URL (?sys=…&valid=…). Invalid values are ignored, not trusted. */
export const asOfSchema = z.object({ sys: optionalInstant.catch(undefined), valid: optionalInstant.catch(undefined) });
export type AsOf = z.infer<typeof asOfSchema>;

export type CreateMemoryInput = z.infer<typeof createMemorySchema>;
export type RecordChangeInput = z.infer<typeof recordChangeSchema>;
export type LinkInput = z.infer<typeof linkSchema>;
export type FlagConflictInput = z.infer<typeof flagConflictSchema>;
export type ResolveConflictInput = z.infer<typeof resolveConflictSchema>;
