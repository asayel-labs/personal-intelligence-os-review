"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { MemoryError } from "@/lib/memory/errors";
import { context } from "@/lib/memory/service";
import { idSchema } from "@/lib/memory/schemas";
import { DOMAINS } from "./facets";
import { setChangeLabel, setMemoryDomain } from "./service";

/**
 * Owner corrections to the analysis: plain form actions, usable without JavaScript.
 * Not destructive (the previous label stays in history), so no confirmation step.
 */
const LABELS = ["new_knowledge", "world_change", "status_change", "elaboration", "rewording", "restatement", "correction", "retraction"] as const;
const labelSchema = z.object({ id: idSchema.shape.id, label: z.enum(LABELS) });
const domainSchema = z.object({ id: idSchema.shape.id, domain: z.enum(DOMAINS as unknown as [string, ...string[]]) });

async function guarded(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    if (!(e instanceof MemoryError)) throw e; // not found / forbidden: nothing changes, nothing leaks
  }
  revalidatePath("/[lang]/evolution", "layout");
}

export async function setChangeLabelAction(fd: FormData): Promise<void> {
  const parsed = labelSchema.safeParse({ id: fd.get("id"), label: fd.get("label") });
  if (!parsed.success) return;
  await guarded(async () => setChangeLabel(await context(), parsed.data.id, parsed.data.label));
}

export async function setMemoryDomainAction(fd: FormData): Promise<void> {
  const parsed = domainSchema.safeParse({ id: fd.get("id"), domain: fd.get("domain") });
  if (!parsed.success) return;
  await guarded(async () => setMemoryDomain(await context(), parsed.data.id, parsed.data.domain as never));
}
