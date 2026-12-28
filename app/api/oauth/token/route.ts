import type { NextRequest } from "next/server";
import { outside } from "@/lib/external/db";
import { noStore, oauthError, originOf, readForm } from "@/lib/external/http";
import { ACCESS_SECONDS, challengeOf, hash, resourceOf, secret, VERIFIER } from "@/lib/external/oauth";

/** Code or refresh token → a new pair. Every rule is enforced in the database, where it is atomic. */
export async function POST(request: NextRequest) {
  const origin = originOf(request);
  if (!origin) return new Response(null, { status: 404 });
  const form = await readForm(request);
  if (!form) return oauthError("invalid_request");
  const get = (k: string) => form.get(k) ?? "";
  const resource = resourceOf(origin);
  if (form.has("resource") && get("resource") !== resource) return oauthError("invalid_target");
  const access = secret();
  const refresh = secret();
  const db = outside();
  let reply;
  if (get("grant_type") === "authorization_code") {
    if (!get("code") || !get("client_id") || !get("redirect_uri") || !VERIFIER.test(get("code_verifier"))) return oauthError("invalid_request");
    reply = await db.rpc("mcp_exchange", {
      p_code_hash: hash(get("code")), p_client_id: get("client_id"), p_redirect_uri: get("redirect_uri"), p_challenge: challengeOf(get("code_verifier")),
      p_resource: resource, p_access_hash: hash(access), p_refresh_hash: hash(refresh),
    });
  } else if (get("grant_type") === "refresh_token") {
    if (!get("refresh_token") || !get("client_id")) return oauthError("invalid_request");
    reply = await db.rpc("mcp_refresh", { p_refresh_hash: hash(get("refresh_token")), p_client_id: get("client_id"), p_access_hash: hash(access), p_new_refresh_hash: hash(refresh) });
  } else return oauthError("unsupported_grant_type");
  // A failure of ours must not look like a bad code: the app would throw away a good refresh token.
  if (reply.error || !reply.data) return oauthError("temporarily_unavailable", 503);
  if (!reply.data.ok) return oauthError("invalid_grant");
  return Response.json({ access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: (reply.data.scopes ?? []).join(" ") }, { headers: noStore });
}
