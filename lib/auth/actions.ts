"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { REQUEST_COOKIE } from "@/lib/external/oauth";
import { getActionLocale } from "@/lib/i18n/get-dictionary";

export type AuthErrorCode = "invalid" | "credentials" | "unconfirmed" | "rateLimited" | "exists" | "generic";
export type AuthState = { error?: AuthErrorCode; notice?: "checkEmail"; email?: string } | undefined;

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  // bcrypt (Supabase Auth) only uses the first 72 bytes.
  password: z.string().min(8).max(72),
});

function mapError(code: string | undefined, status: number | undefined): AuthErrorCode {
  if (code === "invalid_credentials") return "credentials";
  if (code === "email_not_confirmed") return "unconfirmed";
  if (code === "user_already_exists" || code === "email_exists") return "exists";
  if (code === "over_request_rate_limit" || code === "over_email_send_rate_limit" || status === 429) return "rateLimited";
  return "generic";
}

export async function signIn(_prev: AuthState, form: FormData): Promise<AuthState> {
  const parsed = credentials.safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: "invalid", email: String(form.get("email") ?? "") };
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: mapError(error.code, error.status), email: parsed.data.email };
  // An outside tool sent the owner here to sign in: go on to its request.
  const asked = (await cookies()).has(REQUEST_COOKIE);
  redirect(`/${await getActionLocale()}${asked ? "/authorize" : ""}`);
}

export async function signUp(_prev: AuthState, form: FormData): Promise<AuthState> {
  const parsed = credentials.safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: "invalid", email: String(form.get("email") ?? "") };
  const locale = await getActionLocale();
  const h = await headers();
  // Prefer the configured public origin (deployment); request headers are only a local-dev fallback,
  // and Supabase's exact redirect allow-list is the final guard (security review).
  const configured = process.env.SITE_URL?.replace(/\/+$/, "");
  const origin = configured && /^https?:\/\/[^/\s]+$/.test(configured) ? configured : h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    ...parsed.data,
    options: { emailRedirectTo: `${origin}/${locale}/auth/callback`, data: { locale } },
  });
  if (error) return { error: mapError(error.code, error.status), email: parsed.data.email };
  // With email confirmation on, no session is returned until the link is opened.
  if (!data.session) return { notice: "checkEmail", email: parsed.data.email };
  redirect(`/${locale}`);
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect(`/${await getActionLocale()}/sign-in`);
}
