// Google Drive connector. Scope drive.file: Google itself refuses every file the owner did not
// pick, so "only the chosen files" is enforced by the provider and not by this code.
import { extractPdfText } from "../ingest/pdf.ts";
import { endpoints } from "./config.ts";
import { check, json, request } from "./http.ts";
import { documentStatements } from "./document-parse.ts";
import { oneLine } from "./text.ts";
import { ProviderError, type ReadContext, type Reading, type Resource } from "./types.ts";

const FIELDS = "id,name,mimeType,modifiedTime,createdTime,version,size,trashed,webViewLink,capabilities(canDownload)";
const FILE_BYTES = 4 * 1024 * 1024;
const GOOGLE_DOC = "application/vnd.google-apps.document";
export const DRIVE_TYPES: readonly string[] = [GOOGLE_DOC, "text/plain", "text/markdown", "application/pdf"];
type File = { id: string; name: string; mimeType: string; modifiedTime?: string; createdTime?: string; version?: string; size?: string; trashed?: boolean; webViewLink?: string; capabilities?: { canDownload?: boolean } };

const get = (token: string, path: string, q: Record<string, string>, maxBytes?: number) =>
  request(`${endpoints().driveApi}${path}?${new URLSearchParams(q)}`, { headers: { Authorization: `Bearer ${token}` }, maxBytes, timeoutMs: 20_000 });
const meta = async (token: string, id: string) => json<File>(check(await get(token, `/files/${encodeURIComponent(id)}`, { fields: FIELDS, supportsAllDrives: "true" })));

export async function account(token: string): Promise<{ id: string; label: string }> {
  const { user } = json<{ user?: { permissionId?: string; emailAddress?: string } }>(check(await get(token, "/about", { fields: "user(permissionId,emailAddress)" })));
  const label = oneLine(user?.emailAddress, 300);
  const id = oneLine(user?.permissionId, 300) || label;
  if (!id) throw new ProviderError("invalid_response");
  return { id, label: label || "Google Drive" };
}

/** Names of the files just picked. One that cannot be read is left out. */
export async function describe(token: string, ids: string[]): Promise<{ externalId: string; name: string; url: string | null }[]> {
  const out = [];
  for (const id of ids) {
    try {
      const f = await meta(token, id);
      if (!f.trashed) out.push({ externalId: f.id, name: oneLine(f.name, 200) || f.id, url: f.webViewLink ?? null });
    } catch (e) {
      if (!(e instanceof ProviderError) || e.code === "reauth" || e.code === "rate_limited") throw e;
    }
  }
  return out;
}

async function body(token: string, f: File): Promise<string> {
  if (f.mimeType === GOOGLE_DOC) return check(await get(token, `/files/${encodeURIComponent(f.id)}/export`, { mimeType: "text/plain" }, FILE_BYTES)).text;
  if (Number(f.size ?? 0) > FILE_BYTES) throw new ProviderError("too_large");
  if (f.mimeType !== "application/pdf") return check(await get(token, `/files/${encodeURIComponent(f.id)}`, { alt: "media", supportsAllDrives: "true" }, FILE_BYTES)).text;
  const pdf = await extractPdfText(await bytes(token, f.id));
  if (!pdf.ok) throw new ProviderError("unsupported");
  return pdf.text;
}

/** A PDF must arrive as bytes, not decoded text. */
async function bytes(token: string, id: string): Promise<Uint8Array> {
  const url = `${endpoints().driveApi}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new ProviderError(res.status === 401 ? "reauth" : "unavailable");
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > FILE_BYTES) throw new ProviderError("too_large");
    return buf;
  } catch (e) {
    throw e instanceof ProviderError ? e : new ProviderError("unavailable");
  }
}

export async function read(token: string, res: Resource, ctx: ReadContext & { idByFingerprint: ReadonlyMap<string, string> }): Promise<Reading> {
  let f: File;
  try {
    f = await meta(token, res.externalId);
  } catch (e) {
    if (e instanceof ProviderError && e.code === "not_found") return { state: "gone" };
    throw e;
  }
  if (f.trashed) return { state: "gone" };
  const stamp = `${f.version ?? ""}|${f.modifiedTime ?? ""}`;
  if (res.cursor.version === stamp) return { state: "unchanged" };
  if (!DRIVE_TYPES.includes(f.mimeType) || f.capabilities?.canDownload === false) throw new ProviderError("unsupported");
  const out = documentStatements(f, await body(token, f), ctx.previousText, ctx.idByFingerprint, ctx.now);
  return { state: "read", name: oneLine(f.name, 200) || res.name, url: f.webViewLink, sourceTitle: `Google Drive · ${oneLine(f.name, 200)}`, ...out, cursor: { version: stamp } };
}
