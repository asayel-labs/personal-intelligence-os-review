import type { NextRequest } from "next/server";
import { originOf } from "@/lib/external/http";
import { MCP_PATH, resourceMetadata } from "@/lib/external/oauth";

/** RFC 9728: at the root and at the path of the MCP address, nowhere else. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ path?: string[] }> }) {
  const { path } = await params;
  const origin = originOf(request);
  return origin && (!path || `/${path.join("/")}` === MCP_PATH) ? Response.json(resourceMetadata(origin)) : new Response(null, { status: 404 });
}
