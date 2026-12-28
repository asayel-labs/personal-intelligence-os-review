import { NextResponse, type NextRequest } from "next/server";
import { findClient } from "@/lib/external/client";
import { originOf } from "@/lib/external/http";
import { answerUrl, FIELDS, readRequest, redirectAllowed, REQUEST_COOKIE, REQUEST_SECONDS } from "@/lib/external/oauth";
import { defaultLocale } from "@/lib/i18n/config";

/** An outside tool asks for access. Checked here, kept in a cookie while the owner signs in, then shown for consent. */
export async function GET(request: NextRequest) {
  const origin = originOf(request);
  if (!origin) return new Response(null, { status: 404 });
  const q = request.nextUrl.searchParams;
  const page = `${origin}/${defaultLocale}/authorize`;
  const go = (url: string) => {
    const res = NextResponse.redirect(url);
    res.headers.set("Cache-Control", "no-store");
    return res;
  };
  // An unknown app or a foreign return address gets nothing sent back to it.
  const client = q.getAll("client_id").length === 1 ? await findClient(q.get("client_id")) : null;
  if (!client) return go(`${page}?problem=client`);
  const redirectUri = q.getAll("redirect_uri").length === 1 ? q.get("redirect_uri")! : "";
  if (!redirectAllowed(client, redirectUri)) return go(`${page}?problem=redirect`);
  const r = readRequest(q, origin);
  if (!r.ok) return go(answerUrl(redirectUri, origin, q.getAll("state").length === 1 ? q.get("state") : null, { error: r.error }));

  const kept = new URLSearchParams(FIELDS.flatMap((f) => (q.has(f) ? [[f, q.get(f)!]] : [])));
  if (kept.toString().length > 3500) return go(answerUrl(redirectUri, origin, null, { error: "invalid_request" }));
  const res = go(page);
  res.cookies.set(REQUEST_COOKIE, kept.toString(), { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), path: "/", maxAge: REQUEST_SECONDS });
  return res;
}
