import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isLocale } from "@/lib/i18n/config";

// Email-confirmation landing (PKCE): exchange the one-time code for a session cookie.
export async function GET(request: NextRequest, ctx: RouteContext<"/[lang]/auth/callback">) {
  const { lang } = await ctx.params;
  const locale = isLocale(lang) ? lang : "ar";
  const code = request.nextUrl.searchParams.get("code");
  const url = request.nextUrl.clone();
  url.search = "";
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      url.pathname = `/${locale}`;
      return NextResponse.redirect(url);
    }
  }
  url.pathname = `/${locale}/sign-in`;
  url.searchParams.set("error", "callback");
  return NextResponse.redirect(url);
}
