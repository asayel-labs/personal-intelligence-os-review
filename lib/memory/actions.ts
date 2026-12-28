"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { defaultLocale, isLocale } from "@/lib/i18n/config";
import { z } from "zod";
import { MemoryError, type MemoryErrorKind } from "./errors";
import {
  createMemorySchema, flagConflictSchema, idSchema, linkSchema, recordChangeSchema, resolveConflictSchema,
} from "./schemas";
import * as memory from "./service";
import { detectConflictsOnWrite } from "./conflicts";

/**
 * Result shape for useActionState: field errors for the form, or a categorized failure.
 * `conflicts` = possible conflicts flagged by detection on write (never blocks the write).
 */
export type ActionState =
  | { ok?: boolean; id?: string; error?: MemoryErrorKind | "validation"; fields?: Record<string, string>; conflicts?: number }
  | undefined;

function fieldErrors(e: z.ZodError) {
  const out: Record<string, string> = {};
  for (const issue of e.issues) out[String(issue.path[0] ?? "form")] ??= issue.message;
  return out;
}

async function run(fn: () => Promise<string | void>): Promise<ActionState> {
  try {
    const id = await fn();
    revalidatePath("/[lang]", "layout");
    return { ok: true, id: id ?? undefined };
  } catch (e) {
    if (e instanceof MemoryError) return { error: e.kind };
    // Redirects (unauthenticated) and framework control flow must propagate.
    throw e;
  }
}

const form = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === "string"));

export async function createMemoryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = createMemorySchema.safeParse(form(fd));
  if (!parsed.success) return { error: "validation", fields: fieldErrors(parsed.error) };
  let conflicts = 0;
  const state = await run(async () => {
    const ctx = await memory.context();
    const created = await memory.createMemory(ctx, parsed.data);
    const { title, content, validFrom, validTo } = parsed.data;
    conflicts = await detectConflictsOnWrite(ctx, { memoryId: created.memory_id, versionId: created.version_id, title, content, validFrom, validTo });
    return created.memory_id;
  });
  return state?.ok ? { ...state, conflicts } : state;
}

export async function recordChangeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = recordChangeSchema.safeParse(form(fd));
  if (!parsed.success) return { error: "validation", fields: fieldErrors(parsed.error) };
  let conflicts = 0;
  const state = await run(async () => {
    const ctx = await memory.context();
    const versionId = await memory.recordChange(ctx, parsed.data);
    const { changeType, memoryId, title, content, validFrom, validTo } = parsed.data;
    if (changeType !== "retract" && title && content) {
      conflicts = await detectConflictsOnWrite(ctx, { memoryId, versionId, title, content, validFrom, validTo });
    }
    return versionId;
  });
  return state?.ok ? { ...state, conflicts } : state;
}

export async function flagConflictAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = flagConflictSchema.safeParse(form(fd));
  if (!parsed.success) return { error: "validation", fields: fieldErrors(parsed.error) };
  return run(async () => memory.flagConflict(await memory.context(), parsed.data, "user"));
}

/** Resolution is a user action only: the audit trigger records it. */
export async function resolveConflictAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = resolveConflictSchema.safeParse(form(fd));
  if (!parsed.success) return { error: "validation", fields: fieldErrors(parsed.error) };
  return run(async () => memory.resolveConflict(await memory.context(), parsed.data));
}

export async function redactVersionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = idSchema.safeParse({ id: fd.get("id") });
  if (!parsed.success) return { error: "validation" };
  return run(async () => memory.redactVersion(await memory.context(), parsed.data.id));
}

export async function deleteMemoryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = idSchema.safeParse({ id: fd.get("id") });
  if (!parsed.success || fd.get("confirm") !== "delete") return { error: "validation" };
  return run(async () => {
    const ok = await memory.deleteMemory(await memory.context(), parsed.data.id);
    if (!ok) throw new MemoryError("not_found");
  });
}

const aiAccessSchema = z.object({ id: idSchema.shape.id, access: z.enum(["allowed", "private"]) });

/** Mark one memory private (never sent to AI) or AI-allowed. Not destructive: no confirmation. */
export async function setAiAccessAction(fd: FormData): Promise<void> {
  const parsed = aiAccessSchema.safeParse({ id: fd.get("id"), access: fd.get("access") });
  if (!parsed.success) return;
  try {
    await memory.setAiAccess(await memory.context(), parsed.data.id, parsed.data.access);
  } catch (e) {
    if (!(e instanceof MemoryError)) throw e;
  }
  revalidatePath("/[lang]", "layout");
}

/** Delete from the memory's own page, then leave it (the page no longer exists). */
export async function deleteMemoryAndLeaveAction(prev: ActionState, fd: FormData): Promise<ActionState> {
  const state = await deleteMemoryAction(prev, fd);
  const lang = fd.get("lang");
  if (state?.ok) redirect(`/${isLocale(typeof lang === "string" ? lang : null) ? lang : defaultLocale}/evolution/record?deleted=1`);
  return state;
}

export async function createLinkAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = linkSchema.safeParse(form(fd));
  if (!parsed.success) return { error: "validation", fields: fieldErrors(parsed.error) };
  return run(async () => memory.createLink(await memory.context(), parsed.data));
}

export async function retractLinkAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = idSchema.safeParse({ id: fd.get("id") });
  if (!parsed.success) return { error: "validation" };
  return run(async () => memory.retractLink(await memory.context(), parsed.data.id));
}
