import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { evalRequest, EVAL_MAX_BODY_BYTES } from "@/lib/eval/protocol";
import { EvalBadRequest, runCase, usageMarker, usageSince } from "@/lib/eval/cases";

/**
 * Evaluation endpoint. Exists only when the server was started with
 * PIOS_EVAL=1 (`PIOS_EVAL=1 npm run start:sandbox`) and never on Vercel: otherwise every request
 * gets a plain 404. Requires the signed-in session cookie of a demo-flagged account
 * (profiles.is_demo, which clients cannot set) and runs exactly one eval case per request through
 * the production code paths as that user, under RLS. It is not a privileged path: it can do
 * nothing the same user could not do through the app's own actions.
 */
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function enabled() {
  return process.env.PIOS_EVAL === "1" && !process.env.VERCEL && !process.env.VERCEL_ENV;
}

const fail = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status, headers });

export async function POST(request: NextRequest) {
  if (!enabled()) return new NextResponse("Not Found", { status: 404, headers });

  // JSON only (a cross-site form cannot send it without a CORS preflight, which is never granted),
  // and no cross-site callers.
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return fail(415, "json_required");
  if (request.headers.get("sec-fetch-site") === "cross-site") return fail(403, "cross_site");
  const origin = request.headers.get("origin");
  if (origin && URL.parse(origin)?.host !== request.nextUrl.host) return fail(403, "cross_origin");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > EVAL_MAX_BODY_BYTES) return fail(413, "too_large");

  const db = await createClient();
  const { data: claims } = await db.auth.getClaims();
  const sub = claims?.claims?.sub;
  if (typeof sub !== "string") return fail(401, "unauthenticated");
  const email = typeof claims?.claims?.email === "string" ? claims.claims.email : null;
  const ctx = { db, user: { id: sub, email } };

  const { data: profile } = await db.from("profiles").select("is_demo").eq("user_id", sub).maybeSingle();
  if (!profile?.is_demo) return fail(403, "demo_account_required");

  const raw = await request.text();
  if (raw.length > EVAL_MAX_BODY_BYTES) return fail(413, "too_large");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "invalid_json");
  }
  const parsed = evalRequest.safeParse(body);
  if (!parsed.success) return fail(400, "invalid_request");

  const started = Date.now();
  try {
    const marker = await usageMarker(ctx);
    const result = await runCase(ctx, parsed.data);
    const usage = await usageSince(ctx, marker);
    return NextResponse.json({ ok: true, result, usage, serverMs: Date.now() - started }, { headers });
  } catch (e) {
    if (e instanceof EvalBadRequest) return fail(400, e.message);
    // lib code throws stable, content-free messages ("search failed"); truncated all the same.
    return fail(500, e instanceof Error ? e.message.slice(0, 120) : "failed");
  }
}
