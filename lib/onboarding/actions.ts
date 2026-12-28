"use server";

import { refresh } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import ar from "@/lib/i18n/dictionaries/ar";
import en from "@/lib/i18n/dictionaries/en";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, locales, type Locale } from "@/lib/i18n/config";
import { extractSource, type ExtractResult } from "@/lib/ingest/extract";
import { intakeText, type IntakeResult } from "@/lib/ingest/service";
import { MemoryError } from "@/lib/memory/errors";
import { createMemorySchema, linkSchema } from "@/lib/memory/schemas";
import { context, createLink, createMemory } from "@/lib/memory/service";
import { epistemicOf, goalsInputSchema } from "./goals";
import { loadOnboarding, saveLocale, saveOnboarding } from "./service";
import { addBatch, applyOp, INTRO_MAX_CHARS, isFinished, opInputSchema } from "./state";

/**
 * Server actions of the onboarding flow (/[lang]/welcome). Each one re-verifies the session
 * (context() → requireUser), validates its input with zod, and writes only through lib/ingest,
 * lib/memory and the user's own profile row. The page's locale arrives as a validated field:
 * Server Actions have no root params (never getLocale() here).
 */

const lang = z.enum(locales);
const uuid = z.string().uuid();
const dict = (l: Locale) => (l === "ar" ? ar : en).onboarding;
const now = () => new Date().toISOString();

export type StepFormState = { error?: "invalid" | "failed" } | undefined;

const stepFormSchema = opInputSchema.extend({ lang, goto: lang.optional() });

/**
 * next / skip / back / skip_all / restart, from the step controls form (the pressed button carries
 * `op`). Finishing, or skipping the rest, goes to Today. `goto` switches the flow to the language
 * the user just chose in step 1.
 */
export async function onboardingStepAction(_prev: StepFormState, fd: FormData): Promise<StepFormState> {
  const parsed = stepFormSchema.safeParse({
    op: fd.get("op"),
    step: fd.get("step"),
    lang: fd.get("lang"),
    goto: fd.get("goto") || undefined,
  });
  if (!parsed.success) return { error: "invalid" };
  const { op, step, lang: current, goto } = parsed.data;
  const ctx = await context();
  const { state } = await loadOnboarding(ctx);
  const { state: next, changed } = applyOp(state, op, step, now());
  if (changed && !(await saveOnboarding(ctx, next))) return { error: "failed" };
  if (changed && op !== "restart" && isFinished(next)) redirect(`/${goto ?? current}`);
  if (goto && goto !== current) redirect(`/${goto}/welcome`);
  refresh();
  return {};
}

export type IntroResult = IntakeResult & { localeSaved?: boolean };

// Raw length is bounded before trimming; the precise limit applies to the trimmed text.
const introSchema = z.object({ lang, language: lang, text: z.string().max(INTRO_MAX_CHARS * 2) });

/**
 * Step 1: stores the introduction as a `note` source through the Inbox intake (no approval: the
 * user wrote it) and saves the preferred language. Extraction runs as a separate step.
 */
export async function introAction(fd: FormData): Promise<IntroResult> {
  const parsed = introSchema.safeParse({ lang: fd.get("lang"), language: fd.get("language"), text: fd.get("text") });
  if (!parsed.success) {
    const raw = fd.get("text");
    return { ok: false, error: typeof raw === "string" && raw.length > INTRO_MAX_CHARS * 2 ? "too_long" : "db" };
  }
  const text = parsed.data.text.trim();
  if (!text) return { ok: false, error: "empty" };
  if (text.length > INTRO_MAX_CHARS) return { ok: false, error: "too_long" };
  const ctx = await context();
  const stored = await intakeText(ctx, text, dict(parsed.data.lang).intro.sourceTitle);
  if (!stored.ok) return stored;
  const localeSaved = await saveLocale(ctx, parsed.data.language);
  // Same cookie the language switch writes: paths without a locale open in this language.
  if (localeSaved) (await cookies()).set(LOCALE_COOKIE, parsed.data.language, { path: "/", maxAge: LOCALE_COOKIE_MAX_AGE, sameSite: "lax" });
  return { ...stored, localeSaved };
}

/**
 * Extraction for onboarding (steps 1 and 3): the Inbox extraction, with the self-introduction focus
 * for step 1. The resulting review batch is recorded for the single review screen (step 4).
 */
export async function extractForOnboardingAction(sourceId: string, focus: "intro" | "import"): Promise<ExtractResult> {
  if (!uuid.safeParse(sourceId).success || (focus !== "intro" && focus !== "import")) return { ok: false, error: "not_found" };
  const ctx = await context();
  const result = await extractSource(ctx, sourceId, focus === "intro" ? { focus: "self_intro" } : {});
  const batchId = result.batchId;
  if (batchId) {
    const { state } = await loadOnboarding(ctx);
    if (!state.batchIds.includes(batchId)) await saveOnboarding(ctx, addBatch(state, batchId, now()));
  }
  refresh();
  return result;
}

export type GoalsResult = {
  ok: boolean;
  error?: "invalid" | "failed" | "links";
  /** row key → memory id, for every row that now exists (sent back on a retry so nothing is created twice). */
  created: Record<string, string>;
  /** keys of links that were created (a retry leaves them out). */
  linkedKeys: string[];
};

/**
 * Step 2: goals and projects are user-authored, so they become memories directly through lib/memory
 * (origin 'user', no proposal); "advances_goal" links carry the reason the user typed.
 * On success the step is completed.
 */
export async function createGoalsAction(input: { lang: string; rows: unknown; links: unknown }): Promise<GoalsResult> {
  const l = lang.safeParse(input.lang);
  const parsed = goalsInputSchema.safeParse({ rows: input.rows, links: input.links });
  if (!l.success || !parsed.success) return { ok: false, error: "invalid", created: {}, linkedKeys: [] };
  const reason = dict(l.data).goals.reason;
  const ctx = await context();

  const created: Record<string, string> = {};
  for (const row of parsed.data.rows) {
    if (row.memoryId) {
      created[row.key] = row.memoryId;
      continue;
    }
    const m = createMemorySchema.safeParse({ kind: row.kind, title: row.title, content: row.line, epistemic: epistemicOf(row.kind), reason });
    if (!m.success) return { ok: false, error: "invalid", created, linkedKeys: [] };
    try {
      created[row.key] = (await createMemory(ctx, m.data)).memory_id;
    } catch (e) {
      if (e instanceof MemoryError) return { ok: false, error: "failed", created, linkedKeys: [] };
      throw e;
    }
  }

  const linkedKeys: string[] = [];
  let linkFailed = false;
  for (const link of parsed.data.links) {
    const input = linkSchema.safeParse({ from: created[link.project], to: created[link.goal], relation: "advances_goal", reason: link.reason });
    if (!input.success) {
      linkFailed = true;
      continue;
    }
    try {
      await createLink(ctx, input.data);
      linkedKeys.push(link.key);
    } catch (e) {
      if (!(e instanceof MemoryError)) throw e;
      linkFailed = true;
    }
  }
  if (linkFailed) {
    refresh();
    return { ok: false, error: "links", created, linkedKeys };
  }

  const { state } = await loadOnboarding(ctx);
  const { state: next, changed } = applyOp(state, "next", "goals", now());
  if (changed && !(await saveOnboarding(ctx, next))) return { ok: false, error: "failed", created, linkedKeys };
  refresh();
  return { ok: true, created, linkedKeys };
}
