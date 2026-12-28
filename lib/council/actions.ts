"use server";

import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { context } from "@/lib/memory/service";
import { classifyDbError } from "@/lib/memory/errors";
import type { ActionState } from "@/lib/memory/actions";
import { locales } from "@/lib/i18n/config";
import { COUNCIL_MODES, QUESTION_MAX } from "./protocol";
import { createSession, resumeSession, runNextStep, type RunResult } from "./runner";
import { approveDecision, rejectDecision, type DecisionResult } from "./decision";

// Locale comes from the form/caller and is validated: next/root-params is unavailable in actions.
const localeSchema = z.enum(locales);
const idSchema = z.string().uuid();

export type CreateState = { error?: "validation" | "failed" | "rate_limited"; question?: string } | undefined;

/** New Council sessions per user per hour (each can spend up to 10 model calls; light: 4). */
const SESSIONS_PER_HOUR = 6;

const createSchema = z.object({
  question: z.string().trim().min(5).max(QUESTION_MAX),
  locale: localeSchema,
  mode: z.enum(COUNCIL_MODES).default("full"),
  fresh: z.boolean().default(false),
});

export async function createSessionAction(_prev: CreateState, fd: FormData): Promise<CreateState> {
  const raw = {
    question: String(fd.get("question") ?? ""),
    locale: String(fd.get("locale") ?? ""),
    mode: fd.get("mode") === "light" ? "light" : "full",
    fresh: fd.get("fresh") === "1",
  };
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return { error: "validation", question: raw.question.slice(0, QUESTION_MAX) };
  let id: string;
  let reused = false;
  try {
    const ctx = await context();
    const { count } = await ctx.db
      .from("council_sessions")
      .select("id", { count: "exact", head: true })
      .gte("created_at", new Date(Date.now() - 3_600_000).toISOString());
    if ((count ?? 0) >= SESSIONS_PER_HOUR) return { error: "rate_limited", question: parsed.data.question };
    ({ id, reused } = await createSession(ctx, parsed.data.question, parsed.data.locale, { mode: parsed.data.mode, fresh: parsed.data.fresh }));
  } catch {
    return { error: "failed", question: parsed.data.question };
  }
  redirect(reused ? `/${parsed.data.locale}/council/${id}?reused=1` : `/${parsed.data.locale}/council/${id}?run=1`);
}

/** Runs exactly one protocol step (bounded work per request); the client calls again to advance. */
export async function runStepAction(input: { sessionId: string; locale: string }): Promise<RunResult | { status: "invalid" } | { status: "error" }> {
  const parsed = z.object({ sessionId: idSchema, locale: localeSchema }).safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const ctx = await context();
  let result: RunResult | { status: "error" };
  try {
    result = await runNextStep(ctx, parsed.data.sessionId, parsed.data.locale);
  } catch {
    result = { status: "error" };
  }
  refresh();
  return result;
}

/** The owner's explicit "continue from the last good step" after a failed call. */
export async function resumeSessionAction(input: { sessionId: string }): Promise<{ status: "ok" | "not_resumable" | "invalid" | "error" }> {
  const parsed = z.object({ sessionId: idSchema }).safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  try {
    const ok = await resumeSession(await context(), parsed.data.sessionId);
    refresh();
    return { status: ok ? "ok" : "not_resumable" };
  } catch {
    return { status: "error" };
  }
}

const decisionSchema = z.object({
  sessionId: idSchema,
  title: z.string().trim().min(1).max(300),
  content: z.string().trim().min(1).max(20000),
});

export async function approveDecisionAction(input: z.input<typeof decisionSchema>): Promise<DecisionResult | { status: "invalid" }> {
  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const result = await approveDecision(await context(), parsed.data.sessionId, { title: parsed.data.title, content: parsed.data.content });
  refresh();
  return result;
}

export async function rejectDecisionAction(input: { sessionId: string }): Promise<DecisionResult | { status: "invalid" }> {
  const parsed = z.object({ sessionId: idSchema }).safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const result = await rejectDecision(await context(), parsed.data.sessionId);
  refresh();
  return result;
}

const deleteSchema = z.object({ id: idSchema, lang: localeSchema, confirm: z.literal("delete") });

/**
 * Permanent deletion of one Council session, after the explicit confirm dialog. The database
 * removes its turns and their evidence, redacts the decision proposal it produced and removes that
 * proposal's citations and batch; an approved decision memory stays. Only the owner's session (RLS).
 */
export async function deleteSessionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = deleteSchema.safeParse({ id: fd.get("id"), lang: fd.get("lang"), confirm: fd.get("confirm") });
  if (!parsed.success) return { error: "validation" };
  const ctx = await context();
  const { error } = await ctx.db.rpc("delete_council_session", { p_session_id: parsed.data.id });
  if (error) return { error: classifyDbError(error) };
  revalidatePath("/[lang]", "layout");
  redirect(`/${parsed.data.lang}/council?deleted=1`);
}
