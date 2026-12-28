"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { getActionDictionary, getActionLocale } from "@/lib/i18n/get-dictionary";
import { context } from "@/lib/memory/service";
import { CHOICES, TEXT_MAX, needsDate, type Answer } from "./answer";
import { askAgain, setAside, submitAnswer, type Outcome } from "./service";
import { dayWords, wordsOf } from "./view";

/** Server actions of «ما لم أعرفه بعد». Each one verifies the session and recomputes the question itself: the client only names it. */
const fingerprint = z.string().min(3).max(200);
const answerSchema = z.object({
  fingerprint,
  answer: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("choice"), choice: z.enum(CHOICES), date: z.string().max(10).optional() }),
    z.object({ mode: z.literal("target"), target: z.string().uuid() }),
    z.object({ mode: z.literal("text"), text: z.string().max(TEXT_MAX) }),
    z.object({ mode: z.literal("premise"), text: z.string().max(TEXT_MAX).optional() }),
  ]),
});
export type ActionResult = Outcome | { ok: false; error: "rate_limited" };

const ANSWERS_PER_HOUR = 30; // each stores a source and a review batch

export async function answerAction(input: { fingerprint: string; answer: Answer }): Promise<ActionResult> {
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "failed" };
  const [ctx, t, locale] = await Promise.all([context(), getActionDictionary(), getActionLocale()]);
  const { count, error } = await ctx.db.from("gap_decisions").select("id", { count: "exact", head: true })
    .in("status", ["answered", "premise_rejected"]).gte("decided_at", new Date(Date.now() - 3_600_000).toISOString());
  if (error) return { ok: false, error: "failed" };
  if ((count ?? 0) >= ANSWERS_PER_HOUR) return { ok: false, error: "rate_limited" };

  const G = t.gaps;
  const day = dayWords(locale);
  const a = parsed.data.answer;
  const line = () => {
    if (a.mode === "choice") return needsDate(a.choice) && a.date ? `${G.choices[a.choice]}: ${day(a.date)}` : G.choices[a.choice];
    if (a.mode === "target") return G.choices.linked;
    return a.text?.trim() || G.premise;
  };
  try {
    const r = await submitAnswer(ctx, parsed.data.fingerprint, a, (g) => wordsOf(g, t, locale).question, line, { ...G.write, day });
    refresh();
    return r;
  } catch {
    return { ok: false, error: "failed" };
  }
}

const asideSchema = z.object({ fingerprint, as: z.enum(["week", "month", "quarter", "dismissed", "not_important"]) });
const LATER_DAYS = { week: 7, month: 30, quarter: 90 } as const;

export async function setAsideAction(input: { fingerprint: string; as: z.infer<typeof asideSchema>["as"] }): Promise<ActionResult> {
  const parsed = asideSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "failed" };
  const [ctx, t, locale] = await Promise.all([context(), getActionDictionary(), getActionLocale()]);
  const { as } = parsed.data;
  const later = as === "week" || as === "month" || as === "quarter" ? new Date(Date.now() + LATER_DAYS[as] * 86_400_000).toISOString() : null;
  try {
    const r = await setAside(ctx, parsed.data.fingerprint, later ? "snoozed" : (as as "dismissed" | "not_important"), (g) => wordsOf(g, t, locale).question, later);
    refresh();
    return r;
  } catch {
    return { ok: false, error: "failed" };
  }
}

export async function askAgainAction(fd: FormData): Promise<void> {
  const id = z.string().uuid().safeParse(fd.get("id"));
  if (!id.success) return;
  await askAgain(await context(), id.data);
  refresh();
}
