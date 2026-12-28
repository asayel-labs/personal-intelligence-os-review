import { z } from "zod";

/**
 * Onboarding step 2 — goals & projects (pure; shared by the form and the server action).
 * Rows are user-authored, so they become memories directly (no proposal); links say which project
 * advances which goal, with a reason the user types. Loadable by Node's type stripping.
 */
export const GOAL_LIMITS = { rows: 12, links: 24, title: 200, line: 500, reason: 500 } as const;
export const ROW_KINDS = ["goal", "project"] as const;
export type RowKind = (typeof ROW_KINDS)[number];

/** A row as the form holds it. `memoryId` is set once the row was saved (a retry never creates it twice). */
export type GoalRowDraft = { key: string; kind: RowKind; title: string; line: string; memoryId?: string };
export type GoalLinkDraft = { key: string; project: string; goal: string; reason: string };

const key = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const text = (max: number) => z.string().trim().min(1).max(max);

export const goalRowSchema = z.object({
  key,
  kind: z.enum(ROW_KINDS),
  title: text(GOAL_LIMITS.title),
  line: text(GOAL_LIMITS.line),
  memoryId: z.string().uuid().optional(),
});
export const goalLinkSchema = z.object({ key, project: key, goal: key, reason: text(GOAL_LIMITS.reason) });

export const goalsInputSchema = z
  .object({
    rows: z.array(goalRowSchema).min(1).max(GOAL_LIMITS.rows),
    links: z.array(goalLinkSchema).max(GOAL_LIMITS.links),
  })
  .superRefine((v, ctx) => {
    const kinds = new Map<string, RowKind>();
    v.rows.forEach((r, i) => {
      if (kinds.has(r.key)) ctx.addIssue({ code: "custom", path: ["rows", i, "key"], message: "duplicate" });
      kinds.set(r.key, r.kind);
    });
    const pairs = new Set<string>();
    v.links.forEach((l, i) => {
      if (kinds.get(l.project) !== "project") ctx.addIssue({ code: "custom", path: ["links", i, "project"], message: "bad_link" });
      if (kinds.get(l.goal) !== "goal") ctx.addIssue({ code: "custom", path: ["links", i, "goal"], message: "bad_link" });
      const pair = `${l.project}>${l.goal}`;
      if (pairs.has(pair)) ctx.addIssue({ code: "custom", path: ["links", i, "goal"], message: "duplicate" });
      pairs.add(pair);
    });
  });
export type GoalsInput = z.infer<typeof goalsInputSchema>;

const blank = (s: string) => s.trim() === "";

/**
 * Drops rows the user left completely empty, and links that are completely empty or point at a
 * dropped row. A half-filled row or link is kept, so validation can say what is missing.
 */
export function cleanGoals(rows: readonly GoalRowDraft[], links: readonly GoalLinkDraft[]) {
  const kept = rows.filter((r) => r.memoryId || !blank(r.title) || !blank(r.line));
  const keys = new Set(kept.map((r) => r.key));
  const keptLinks = links.filter((l) => !(blank(l.reason) && !l.project && !l.goal) && (!l.project || keys.has(l.project)) && (!l.goal || keys.has(l.goal)));
  return { rows: kept, links: keptLinks };
}

export type GoalErrorCode = "required" | "too_long" | "bad_link" | "duplicate" | "empty" | "too_many";
/** Field errors keyed `row:<key>:<field>`, `link:<key>:<field>` or `form`. */
export type GoalErrors = Record<string, GoalErrorCode>;

/** Cleans and validates the form; error keys use the row/link keys so the form can mark the field. */
export function validateGoals(rows: readonly GoalRowDraft[], links: readonly GoalLinkDraft[]): { ok: true; data: GoalsInput } | { ok: false; errors: GoalErrors } {
  const cleaned = cleanGoals(rows, links);
  if (cleaned.rows.length === 0) return { ok: false, errors: { form: "empty" } };
  if (cleaned.rows.length > GOAL_LIMITS.rows || cleaned.links.length > GOAL_LIMITS.links) return { ok: false, errors: { form: "too_many" } };
  const parsed = goalsInputSchema.safeParse(cleaned);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: GoalErrors = {};
  for (const issue of parsed.error.issues) {
    const [list, index, field] = issue.path;
    if ((list !== "rows" && list !== "links") || typeof index !== "number") {
      errors.form ??= "required";
      continue;
    }
    const item = list === "rows" ? cleaned.rows[index] : cleaned.links[index];
    const code: GoalErrorCode =
      issue.message === "bad_link" || issue.message === "duplicate" ? issue.message : issue.code === "too_big" ? "too_long" : "required";
    errors[`${list === "rows" ? "row" : "link"}:${item?.key ?? index}:${String(field ?? "form")}`] ??= code;
  }
  return { ok: false, errors };
}

/** Epistemic status of a user-authored row: a goal is something planned; a project is stated as a fact. */
export const epistemicOf = (kind: RowKind) => (kind === "goal" ? "plan" : "fact");
