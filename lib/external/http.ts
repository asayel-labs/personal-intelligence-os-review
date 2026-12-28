import "server-only";
import type { NextRequest } from "next/server";
import { serverOrigin } from "./oauth";

export const originOf = (request: NextRequest) => serverOrigin(request.headers.get("host"));
export const noStore = { "Cache-Control": "no-store", Pragma: "no-cache" };
export const oauthError = (error: string, status = 400) => Response.json({ error }, { status, headers: noStore });

/** A small form body with no repeated field, or null. */
export async function readForm(request: NextRequest): Promise<URLSearchParams | null> {
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return null;
  if (Number(request.headers.get("content-length") ?? 0) > 8192) return null;
  const text = await request.text();
  if (text.length > 8192) return null;
  const form = new URLSearchParams(text);
  return new Set(form.keys()).size === form.size ? form : null;
}
