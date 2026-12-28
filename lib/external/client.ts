import "server-only";
import { request } from "@/lib/connectors/http";
import { knownClient, readClient, type Client } from "./oauth";

const KEEP_MS = 10 * 60_000;
const seen = new Map<string, { client: Client; until: number }>();

/** Reads the app's metadata document from its own host: small, quick, no redirects. */
export async function findClient(id: string | null): Promise<Client | null> {
  if (!id || id.length > 300 || !knownClient(id)) return null;
  const hit = seen.get(id);
  if (hit && hit.until > Date.now()) return hit.client;
  try {
    const r = await request(id, { maxBytes: 20_000, timeoutMs: 5000, headers: { Accept: "application/json" } }, 2);
    const client = r.status === 200 ? readClient(id, JSON.parse(r.text)) : null;
    if (client) {
      if (seen.size >= 50) seen.clear();
      seen.set(id, { client, until: Date.now() + KEEP_MS });
    }
    return client;
  } catch {
    return null;
  }
}
