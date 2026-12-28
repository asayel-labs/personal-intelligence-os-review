// OAuth 2.1 for outside AI tools, the pure part: no session, no database.
// This app is both the authorization server and the resource. Codes and tokens are random and only their
// hashes are stored; an app is identified by its own metadata document on a host we already know.
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

type Env = Record<string, string | undefined>;

export const SCOPES = ["knowledge:read", "evidence:read", "history:read", "knowledge:propose"] as const;
export type Scope = (typeof SCOPES)[number];
export const ACCESS_SECONDS = 3600;
export const MCP_PATH = "/api/mcp";
export const REQUEST_COOKIE = "pios_authorize";
export const REQUEST_SECONDS = 600;

/** Where an app's metadata document may live. A fixed list: no request goes to an address a stranger chose. */
const CLIENTS = ["https://claude.ai/oauth/", "https://chatgpt.com/oauth/"];
export function clientPrefixes(env: Env = process.env): string[] {
  const more = (env.MCP_CLIENTS ?? "").split(",").map((s) => s.trim()).filter((s) => /^https:\/\/[a-z0-9.-]+\/\S*$/.test(s));
  return [...CLIENTS, ...more];
}
export function knownClient(id: string, env: Env = process.env): boolean {
  const u = URL.parse(id);
  // Compared after parsing, so "https://claude.ai/oauth/../x" is not what it seems.
  return u !== null && u.href === id && !u.username && !u.password && !u.hash && clientPrefixes(env).some((p) => id.startsWith(p));
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
/** The public address. Deployments must configure it; only a loopback address is taken from the request. */
export function serverOrigin(host: string | null, env: Env = process.env): string | null {
  const set = env.SITE_URL?.replace(/\/+$/, "");
  if (set && /^https?:\/\/[^/\s]+$/.test(set)) return set;
  const u = host ? URL.parse(`http://${host}`) : null;
  return u && !env.VERCEL && LOOPBACK.test(u.hostname) ? u.origin : null;
}
export const resourceOf = (origin: string) => `${origin}${MCP_PATH}`;
export const metadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;
export const isLocal = (origin: string) => LOOPBACK.test(new URL(origin).hostname);

export const secret = () => randomBytes(32).toString("base64url");
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
export const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

export const resourceMetadata = (origin: string) => ({
  resource: resourceOf(origin),
  authorization_servers: [origin],
  scopes_supported: SCOPES,
  bearer_methods_supported: ["header"],
  resource_name: "Personal Intelligence OS",
});
export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/api/oauth/authorize`,
  token_endpoint: `${origin}/api/oauth/token`,
  revocation_endpoint: `${origin}/api/oauth/revoke`,
  response_types_supported: ["code"],
  response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  token_endpoint_auth_methods_supported: ["none"],
  revocation_endpoint_auth_methods_supported: ["none"],
  code_challenge_methods_supported: ["S256"],
  scopes_supported: SCOPES,
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
});

// ── The app asking ──────────────────────────────────────────────────────────
export type Client = { id: string; name: string; host: string; redirectUris: string[] };
const clientDocument = z.object({
  client_id: z.string(),
  client_name: z.string().min(1).max(200),
  redirect_uris: z.array(z.string().max(500)).min(1).max(20),
});
/** The app described by its document, or null when the document is not about this id. */
export function readClient(id: string, document: unknown): Client | null {
  const p = clientDocument.safeParse(document);
  if (!p.success || p.data.client_id !== id) return null;
  // Shown on the consent screen: no control or direction-changing characters.
  const name = p.data.client_name.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 80);
  return name ? { id, name, host: new URL(id).hostname, redirectUris: p.data.redirect_uris } : null;
}

/** Exact match. On this device (RFC 8252 §7.3) the port may differ; elsewhere only https on the app's own host. */
export function redirectAllowed(client: Client, uri: string): boolean {
  const u = URL.parse(uri);
  if (!u || u.hash || u.username || u.password) return false;
  if (u.protocol === "http:" && LOOPBACK.test(u.hostname)) {
    return client.redirectUris.some((r) => {
      const x = URL.parse(r);
      return x !== null && x.protocol === "http:" && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search;
    });
  }
  return u.protocol === "https:" && u.hostname === client.host && client.redirectUris.includes(uri);
}

/** Evidence and history are parts of reading; suggesting stands alone. */
export const withReading = (s: Scope[]): Scope[] => (s.includes("knowledge:read") || !s.some((x) => x === "evidence:read" || x === "history:read") ? s : ["knowledge:read", ...s]);

/** Without reading, evidence and history mean nothing and are dropped. */
export const onlyWhole = (s: Scope[]): Scope[] => (s.includes("knowledge:read") ? s : s.filter((x) => x === "knowledge:propose"));

// ── The request ─────────────────────────────────────────────────────────────
export type AuthRequest = { clientId: string; redirectUri: string; state: string | null; challenge: string; scopes: Scope[] };
export type RequestError = "invalid_request" | "unsupported_response_type" | "invalid_scope" | "invalid_target";
export const FIELDS = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"] as const;

/** Client and redirect address are checked first by the caller; only then may an error be sent there. */
export function readRequest(q: URLSearchParams, origin: string): { ok: true; request: AuthRequest } | { ok: false; error: RequestError } {
  if (FIELDS.some((f) => q.getAll(f).length > 1) || (q.get("state") ?? "").length > 1500) return { ok: false, error: "invalid_request" };
  if (q.get("response_type") !== "code") return { ok: false, error: "unsupported_response_type" };
  const challenge = q.get("code_challenge") ?? "";
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return { ok: false, error: "invalid_request" };
  // There is one resource here; naming another one is an error, naming none means this one.
  if (q.has("resource") && q.get("resource") !== resourceOf(origin)) return { ok: false, error: "invalid_target" };
  const asked = (q.get("scope") ?? "").split(" ").filter(Boolean);
  const scopes = asked.length ? SCOPES.filter((s) => asked.includes(s)) : [...SCOPES];
  if (!scopes.length) return { ok: false, error: "invalid_scope" };
  return {
    ok: true,
    request: { clientId: q.get("client_id")!, redirectUri: q.get("redirect_uri")!, state: q.get("state"), challenge, scopes: withReading(scopes) },
  };
}

/** Back to the app, always saying who answers (RFC 9207). */
export function answerUrl(redirectUri: string, origin: string, state: string | null, params: Record<string, string>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  if (state !== null) u.searchParams.set("state", state);
  u.searchParams.set("iss", origin);
  return u.href;
}
