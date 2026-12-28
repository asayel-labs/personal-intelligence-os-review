import type { NextRequest } from "next/server";
import { outside } from "@/lib/external/db";
import { noStore, originOf } from "@/lib/external/http";
import { clientPrefixes, hash, metadataUrl, resourceOf, SCOPES } from "@/lib/external/oauth";
import { mcp } from "@/lib/external/server";

/** MCP over Streamable HTTP, stateless. The token is checked here and again inside every database function. */
async function handle(request: NextRequest): Promise<Response> {
  const origin = originOf(request);
  if (!origin) return new Response(null, { status: 404 });
  // DNS rebinding: a web page may call this only from the app itself or from a known tool's own site.
  const from = request.headers.get("origin");
  if (from && from !== origin && !clientPrefixes().some((p) => new URL(p).origin === from)) return Response.json({ error: "forbidden_origin" }, { status: 403, headers: noStore });

  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const challenge = (error: string) =>
    Response.json({ error: error || "unauthorized" }, {
      status: 401,
      headers: { ...noStore, "WWW-Authenticate": `Bearer ${error ? `error="${error}", ` : ""}resource_metadata="${metadataUrl(origin)}", scope="${SCOPES.join(" ")}"` },
    });
  if (!token) return challenge(request.headers.has("authorization") ? "invalid_token" : "");
  const { data, error } = await outside().rpc("mcp_status", { p_token_hash: hash(token), p_resource: resourceOf(origin) });
  if (error) return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers: noStore });
  if (!data) return challenge("invalid_token");

  const res = await mcp.fetch(request, { authInfo: { token, clientId: data.client_id, scopes: data.scopes, extra: { origin } } });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
export { handle as GET, handle as POST, handle as DELETE };
