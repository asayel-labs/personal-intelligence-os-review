import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { collectExport } from "@/lib/export/collect";
import { toObsidian, type ExportLink, type ExportMemory, type ExportVersion } from "@/lib/export/markdown";
import { zip } from "@/lib/export/zip";
import { reauthValidUntilFor } from "@/lib/auth/reauth";

// Generated on demand and streamed to the user; never stored server-side (ARCHITECTURE §3).
// A full export is sensitive: it needs a password confirmation from the last five minutes,
// checked here on the verified token, whatever the page showed.
export async function GET(request: NextRequest) {
  const db = await createClient();
  const gate = await reauthValidUntilFor(db);
  if (!gate) return new NextResponse("Unauthorized", { status: 401 });
  if (gate.until === null) {
    return new NextResponse("Confirm your password in Settings before exporting.", {
      status: 403,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const format = request.nextUrl.searchParams.get("format") === "obsidian" ? "obsidian" : "json";
  const exp = await collectExport(db);
  const stamp = new Date().toISOString().slice(0, 10);
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

  if (format === "json") {
    return new NextResponse(JSON.stringify({ format: "personal-intelligence-os/export@1", exported_at: new Date().toISOString(), ...exp }, null, 2), {
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="pios-export-${stamp}.json"` },
    });
  }
  const files = toObsidian(exp.memories as ExportMemory[], exp.versions as ExportVersion[], exp.links as ExportLink[]);
  const body = zip(files.map((f) => ({ name: `pios-${stamp}/${f.name}`, data: f.data })));
  return new NextResponse(Buffer.from(body), {
    headers: { ...headers, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="pios-obsidian-${stamp}.zip"` },
  });
}
