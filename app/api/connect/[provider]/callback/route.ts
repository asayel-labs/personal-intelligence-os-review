import { NextResponse, type NextRequest } from "next/server";
import { keyRing } from "@/lib/connectors/config";
import { FLOW_COOKIE, openFlow } from "@/lib/connectors/oauth";
import { callbackUrl, COOKIE_PATH, settingsUrl } from "@/lib/connectors/route";
import { connect } from "@/lib/connectors/service";
import { isProvider, ProviderError } from "@/lib/connectors/types";
import { getCurrentUser } from "@/lib/auth/user";
import { createClient } from "@/lib/supabase/server";

/** The provider's answer. Accepted once, for the owner who asked, with the state this app issued. */
export async function GET(request: NextRequest, { params }: RouteContext<"/api/connect/[provider]/callback">) {
  const { provider } = await params;
  if (!isProvider(provider)) return new NextResponse(null, { status: 404 });
  const back = (q: Record<string, string>) => {
    const res = NextResponse.redirect(settingsUrl(request, q));
    res.cookies.set(FLOW_COOKIE, "", { path: COOKIE_PATH, maxAge: 0 });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  };
  const user = await getCurrentUser();
  const ring = keyRing();
  if (!user || !ring) return back({ problem: "expired" });
  const q = request.nextUrl.searchParams;
  const flow = openFlow(ring, request.cookies.get(FLOW_COOKIE)?.value, { provider, userId: user.id, state: q.get("state") });
  if (!flow) return back({ problem: "expired" });
  if (q.has("error")) return back({ problem: "denied" });
  const code = q.get("code");
  if (!code || code.length > 2000) return back({ problem: "expired" });
  const picked = (q.get("picked_file_ids") ?? "").split(",").map((x) => x.trim()).filter((x) => /^[\w-]{5,200}$/.test(x));
  try {
    const id = await connect({ db: await createClient(), user }, flow, code, callbackUrl(request, provider), picked);
    return back({ stream: id });
  } catch (e) {
    return back({ problem: e instanceof ProviderError && e.code === "forbidden" ? "permissions" : "failed" });
  }
}
