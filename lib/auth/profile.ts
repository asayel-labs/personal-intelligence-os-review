"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireUser } from "./user";

export type ProfileState = { ok?: boolean; error?: "invalid" | "generic" } | undefined;

const schema = z.object({ display_name: z.string().trim().max(120) });

export async function updateProfile(_prev: ProfileState, form: FormData): Promise<ProfileState> {
  const user = await requireUser();
  const parsed = schema.safeParse({ display_name: form.get("display_name") ?? "" });
  if (!parsed.success) return { error: "invalid" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ display_name: parsed.data.display_name || null })
    .eq("user_id", user.id);
  if (error) return { error: "generic" };
  revalidatePath("/[lang]/settings", "page");
  return { ok: true };
}
