"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { context } from "@/lib/memory/service";
import { locales } from "@/lib/i18n/config";
import { advanceRun, startRun, type AdvanceResult } from "./runner";

// Locale comes from the form/caller and is validated: next/root-params is unavailable in actions.
const localeSchema = z.enum(locales);

export type StartState = { error: "rate_limited" | "failed" | "invalid" } | undefined;

/** Starts a Dream run (or resumes the one already running) and opens it; the page then advances it. */
export async function startDreamAction(_prev: StartState, fd: FormData): Promise<StartState> {
  const locale = localeSchema.safeParse(fd.get("locale"));
  if (!locale.success) return { error: "invalid" };
  let runId: string;
  try {
    const r = await startRun(await context());
    if (!r.ok) return { error: r.error };
    runId = r.runId;
  } catch {
    return { error: "failed" };
  }
  redirect(`/${locale.data}/dream?run=${runId}&go=1`);
}

/** Runs exactly one Dream step (bounded work per request); the client calls again to advance. */
export async function advanceDreamAction(input: { runId: string; locale: string }): Promise<AdvanceResult | { status: "invalid" } | { status: "error" }> {
  const parsed = z.object({ runId: z.string().uuid(), locale: localeSchema }).safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const ctx = await context();
  let result: AdvanceResult | { status: "error" };
  try {
    result = await advanceRun(ctx, parsed.data.runId, parsed.data.locale);
  } catch {
    result = { status: "error" };
  }
  refresh();
  return result;
}
