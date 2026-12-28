"use server";

import { refresh } from "next/cache";
import { context } from "@/lib/memory/service";
import { applyPack, type PackApplyResult } from "@/lib/memory/pack-import";
import { PACK_LIMITS, parsePack, type PackIssue } from "./knowledge-pack";

/** Packs stored per user per hour (each one is a source; the general intake limit is separate). */
const PACKS_PER_HOUR = 10;

export type ImportPackResult =
  | PackApplyResult
  | { ok: false; error: "invalid"; errors: PackIssue[] }
  | { ok: false; error: "too_large" | "rate_limited" };

/**
 * Imports a knowledge pack as the owner's action: no model call, zero tokens. The JSON is
 * parsed and validated again here (the browser preview is never trusted), then applied through
 * lib/memory. Re-running with the same pack resumes and never duplicates.
 */
export async function importPackAction(json: unknown): Promise<ImportPackResult> {
  if (typeof json !== "string" || json.length > PACK_LIMITS.jsonChars) return { ok: false, error: "too_large" };
  const ctx = await context();
  const parsed = parsePack(json);
  if (!parsed.ok) return { ok: false, error: "invalid", errors: parsed.errors };

  const { count, error } = await ctx.db
    .from("sources")
    .select("id", { count: "exact", head: true })
    .like("title", "Knowledge pack · %")
    .gte("ingested_at", new Date(Date.now() - 3_600_000).toISOString());
  if (error) return { ok: false, error: "db" };
  if ((count ?? 0) >= PACKS_PER_HOUR) return { ok: false, error: "rate_limited" };

  const result = await applyPack(ctx, parsed.pack);
  if (result.ok) refresh();
  return result;
}
