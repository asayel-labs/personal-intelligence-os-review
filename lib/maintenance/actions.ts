"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { context } from "@/lib/memory/service";
import { backfillEmbeddings, resetDemo, type BackfillResult, type ResetResult } from "./service";

export async function backfillAction(): Promise<BackfillResult> {
  const r = await backfillEmbeddings(await context());
  revalidatePath("/[lang]/settings", "page");
  return r;
}

export async function resetDemoAction(input: { confirm: string }): Promise<ResetResult | { ok: false; error: "validation" }> {
  if (!z.object({ confirm: z.literal("reset") }).safeParse(input).success) return { ok: false, error: "validation" };
  const r = await resetDemo(await context());
  revalidatePath("/[lang]", "layout");
  return r;
}
