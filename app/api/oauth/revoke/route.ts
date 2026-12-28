import type { NextRequest } from "next/server";
import { outside } from "@/lib/external/db";
import { noStore, oauthError, originOf, readForm } from "@/lib/external/http";
import { hash } from "@/lib/external/oauth";

/** RFC 7009: the app gives up its access. The answer is the same whether or not the token was known. */
export async function POST(request: NextRequest) {
  if (!originOf(request)) return new Response(null, { status: 404 });
  const token = (await readForm(request))?.get("token");
  if (!token) return oauthError("invalid_request");
  const { error } = await outside().rpc("mcp_forget", { p_token_hash: hash(token) });
  return error ? oauthError("temporarily_unavailable", 503) : new Response(null, { status: 200, headers: noStore });
}
