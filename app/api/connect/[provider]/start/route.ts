import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/user";
import { available, keyRing } from "@/lib/connectors/config";
import { authorizeUrl, FLOW_COOKIE, FLOW_SECONDS, newFlow, sealFlow } from "@/lib/connectors/oauth";
import { callbackUrl, COOKIE_PATH, settingsUrl } from "@/lib/connectors/route";
import { isProvider } from "@/lib/connectors/types";

/** Leaves for the provider's own sign-in page. Only from this app: another site cannot start it. */
export async function GET(request: NextRequest, { params }: RouteContext<"/api/connect/[provider]/start">) {
  const { provider } = await params;
  const site = request.headers.get("sec-fetch-site");
  if (!isProvider(provider) || (site && site !== "same-origin" && site !== "none")) return new NextResponse(null, { status: 404 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(settingsUrl(request, {}));
  const ring = keyRing();
  if (!ring || !available(provider)) return NextResponse.redirect(settingsUrl(request, { problem: "not_configured" }));
  const flow = newFlow(provider, user.id);
  const res = NextResponse.redirect(authorizeUrl(flow, callbackUrl(request, provider)));
  res.cookies.set(FLOW_COOKIE, sealFlow(ring, flow), { httpOnly: true, sameSite: "lax", secure: request.nextUrl.protocol === "https:", path: COOKIE_PATH, maxAge: FLOW_SECONDS });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
