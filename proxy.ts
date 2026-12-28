import { NextResponse, type NextRequest } from "next/server";
import { defaultLocale, isActiveLocale, isLocale } from "@/lib/i18n/config";
import { updateSession, withSessionCookies } from "@/lib/supabase/proxy";

// Routes reachable without a session (after the /{locale} prefix).
const PUBLIC = ["/sign-in", "/auth/callback", "/system"];

function isPublic(rest: string) {
  return PUBLIC.some((p) => rest === p || rest.startsWith(`${p}/`));
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const first = pathname.split("/")[1];

  // 1. Paths without a locale prefix → Arabic. A locale that is not served (English) →
  //    the same path in Arabic, keeping the query (old links and bookmarks keep working).
  if (!isActiveLocale(first)) {
    const url = request.nextUrl.clone();
    const rest = isLocale(first) ? pathname.slice(first.length + 1) : pathname === "/" ? "" : pathname;
    url.pathname = `/${defaultLocale}${rest}`;
    return NextResponse.redirect(url);
  }

  // 2. Refresh the Supabase session cookie, then route optimistically. Data access re-verifies
  //    the session on the server (lib/auth), so this is a UX redirect, not the security boundary.
  const { response, userId } = await updateSession(request);
  const rest = pathname.slice(first.length + 1) || "/";

  if (!userId && !isPublic(rest)) {
    const url = request.nextUrl.clone();
    url.pathname = `/${first}/sign-in`;
    url.search = "";
    return withSessionCookies(response, NextResponse.redirect(url));
  }
  if (userId && rest === "/sign-in") {
    const url = request.nextUrl.clone();
    url.pathname = `/${first}`;
    url.search = "";
    return withSessionCookies(response, NextResponse.redirect(url));
  }
  return response;
}

export const config = {
  // Skip Next internals and files with an extension (fonts, icons).
  matcher: ["/((?!_next/|api/|.*\\..*).*)"],
};
