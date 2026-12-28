import "server-only";
import { toMemoryError } from "@/lib/memory/errors";
import type { Ctx } from "@/lib/memory/service";
import type { Json } from "@/lib/supabase/types";
import { isLocale, type Locale } from "@/lib/i18n/config";
import { parseState, type OnboardingState } from "./state";

/**
 * Reads and writes onboarding progress (profiles.onboarding_state) as the signed-in user (RLS; the
 * column is one of the three a client may update). No separate data model: everything else
 * onboarding writes goes through lib/ingest and lib/memory.
 */
export type OnboardingProfile = { state: OnboardingState; locale: Locale | null };

export async function loadOnboarding(ctx: Ctx): Promise<OnboardingProfile> {
  const { data, error } = await ctx.db.from("profiles").select("locale, onboarding_state").eq("user_id", ctx.user.id).maybeSingle();
  if (error) throw new Error("profile could not be loaded");
  return { state: parseState(data?.onboarding_state), locale: isLocale(data?.locale) ? data.locale : null };
}

export async function saveOnboarding(ctx: Ctx, state: OnboardingState): Promise<boolean> {
  const { error } = await ctx.db
    .from("profiles")
    .update({ onboarding_state: state as unknown as Json })
    .eq("user_id", ctx.user.id);
  return !error;
}

export async function saveLocale(ctx: Ctx, locale: Locale): Promise<boolean> {
  const { error } = await ctx.db.from("profiles").update({ locale }).eq("user_id", ctx.user.id);
  return !error;
}

/** Number of the user's active memories, counted up to 1 (all the invitation needs to know). */
export async function hasMemories(ctx: Ctx): Promise<boolean> {
  const { data, error } = await ctx.db.from("memories").select("id").eq("status", "active").limit(1);
  if (error) throw new Error("memories could not be counted");
  return (data ?? []).length > 0;
}

/** First-recorded instant of memories recorded at or after `since` (≤ 300, oldest first). */
export async function recordedSince(ctx: Ctx, since: string | null): Promise<Map<string, string>> {
  if (!since) return new Map();
  const { data, error } = await ctx.db
    .from("memories")
    .select("id, created_at")
    .eq("status", "active")
    .gte("created_at", since)
    .order("created_at", { ascending: true })
    .limit(300);
  if (error) throw toMemoryError(error);
  return new Map((data ?? []).map((m) => [m.id, m.created_at]));
}
