import type { NextRequest } from "next/server";
import { originOf } from "@/lib/external/http";
import { serverMetadata } from "@/lib/external/oauth";

export function GET(request: NextRequest) {
  const origin = originOf(request);
  return origin ? Response.json(serverMetadata(origin)) : new Response(null, { status: 404 });
}
