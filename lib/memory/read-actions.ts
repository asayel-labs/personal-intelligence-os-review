"use server";

import { z } from "zod";
import { MemoryError, type MemoryErrorKind } from "./errors";
import * as memory from "./service";
import { provenanceOf } from "./timeline";

/**
 * Read-only Server Functions for client components that need data on demand
 * (e.g. the Living Brain inspector loads evidence for the selected node).
 * Inputs are validated; the session is verified in memory.context(); RLS applies.
 */
export type EvidenceResult = { ok: true; items: memory.EvidenceView[] } | { ok: false; error: MemoryErrorKind | "validation" };

const evidenceInput = z.object({
  versionId: z.string().uuid(),
  // System time of the view; omitted = now. Only ever narrows what is visible.
  sys: z.iso.datetime({ offset: true }).optional(),
});

export async function evidenceForVersionAction(input: unknown): Promise<EvidenceResult> {
  const parsed = evidenceInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "validation" };
  try {
    const ctx = await memory.context();
    return { ok: true, items: await memory.evidenceFor(ctx, { versionId: parsed.data.versionId }, parsed.data.sys) };
  } catch (e) {
    if (e instanceof MemoryError) return { ok: false, error: e.kind };
    throw e;
  }
}

/**
 * The original text behind a citation, read on demand (never stored in the answer, so deleting the
 * memory or source leaves no copy in old messages). RLS = ownership; redacted or retracted
 * versions return nothing rather than a placeholder.
 */
export type OriginalResult = { ok: true; text: string | null } | { ok: false; error: MemoryErrorKind | "validation" };
const originalInput = z.object({ type: z.enum(["version", "chunk"]), id: z.string().uuid() });
const ORIGINAL_MAX = 4000;

export async function citedOriginalAction(input: unknown): Promise<OriginalResult> {
  const parsed = originalInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "validation" };
  try {
    const { db } = await memory.context();
    const { type, id } = parsed.data;
    if (type === "version") {
      const { data } = await db.from("memory_versions").select("content, redacted_at, retracted").eq("id", id).maybeSingle();
      const text = data && !data.redacted_at && !data.retracted ? data.content : null;
      return { ok: true, text: text ? text.slice(0, ORIGINAL_MAX) : null };
    }
    const { data } = await db.from("source_chunks").select("content").eq("id", id).maybeSingle();
    return { ok: true, text: data?.content ? data.content.slice(0, ORIGINAL_MAX) : null };
  } catch (e) {
    if (e instanceof MemoryError) return { ok: false, error: e.kind };
    throw e;
  }
}

/**
 * One step of the knowledge journey (Evolution): a version and the one before it, so the
 * client can show only what changed ("before — now") and step through the memory's versions.
 * Reads the memory's own history (RLS = ownership); redacted text is never returned.
 */
export type JourneyVersion = {
  id: string; no: number; change: string; recordedAt: string; validFrom: string; validTo: string | null; reason: string | null;
  title: string | null; content: string | null; provenance: "user" | "approved_proposal" | "system"; origin: string; retracted: boolean;
};
export type JourneyResult = { ok: true; versions: JourneyVersion[]; at: number } | { ok: false; error: MemoryErrorKind | "validation" | "not_found" };
const journeyInput = z.object({ memoryId: z.string().uuid(), versionId: z.string().uuid() });
const JOURNEY_TEXT_MAX = 6000;

export async function journeyStepAction(input: unknown): Promise<JourneyResult> {
  const parsed = journeyInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "validation" };
  try {
    const ctx = await memory.context();
    const rows = await memory.history(ctx, parsed.data.memoryId);
    // Carried rows repeat the previous text unchanged; the journey steps through real changes.
    const versions: JourneyVersion[] = rows
      .filter((r) => r.change_type !== "carry")
      .sort((a, b) => a.version_no - b.version_no)
      .map((r) => ({
        id: r.version_id,
        no: r.version_no,
        change: r.change_type,
        recordedAt: r.sys_from,
        validFrom: r.valid_from,
        validTo: r.valid_to,
        reason: r.change_reason,
        provenance: provenanceOf(r),
        origin: r.origin,
        retracted: r.retracted,
        title: r.redacted_at ? null : r.title,
        content: r.redacted_at || !r.content ? null : r.content.slice(0, JOURNEY_TEXT_MAX),
      }));
    const at = versions.findIndex((v) => v.id === parsed.data.versionId);
    if (at < 0) return { ok: false, error: "not_found" };
    return { ok: true, versions, at };
  } catch (e) {
    if (e instanceof MemoryError) return { ok: false, error: e.kind };
    throw e;
  }
}
