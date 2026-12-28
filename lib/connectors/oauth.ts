// OAuth 2.0 authorization code flow. The state and the PKCE verifier travel in one encrypted,
// http-only cookie bound to the signed-in owner; the provider's answer is accepted once, for ten minutes.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { clientOf, endpoints, SCOPES } from "./config.ts";
import { open, seal, type KeyRing } from "./crypto.ts";
import { check, json, request } from "./http.ts";
import { ProviderError, type Provider } from "./types.ts";

export const FLOW_COOKIE = "pios_connect";
export const FLOW_SECONDS = 600;
export type Flow = { state: string; verifier: string; provider: Provider; userId: string; expires: number; connectionId?: string };
export type Tokens = { access: string; refresh: string | null; expiresAt: string | null };

const rand = () => randomBytes(32).toString("base64url");
const FLOW_BIND = "pios.oauth.flow";

export function newFlow(provider: Provider, userId: string, connectionId?: string, now = Date.now()): Flow {
  return { state: rand(), verifier: rand(), provider, userId, expires: now + FLOW_SECONDS * 1000, connectionId };
}
export function sealFlow(ring: KeyRing, f: Flow): string {
  const s = seal(ring, JSON.stringify(f), FLOW_BIND);
  return `${s.keyVersion}.${s.ciphertext}`;
}
/** The flow this answer belongs to, or null: another owner, another provider, a wrong or late state. */
export function openFlow(ring: KeyRing, cookie: string | undefined, want: { provider: Provider; userId: string; state: string | null }, now = Date.now()): Flow | null {
  if (!cookie || !want.state) return null;
  const at = cookie.indexOf(".");
  const plain = open(ring, { keyVersion: cookie.slice(0, at), ciphertext: cookie.slice(at + 1) }, FLOW_BIND);
  if (!plain) return null;
  const f = JSON.parse(plain) as Flow;
  const a = Buffer.from(f.state);
  const b = Buffer.from(want.state);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return f.provider === want.provider && f.userId === want.userId && f.expires > now ? f : null;
}

export function authorizeUrl(f: Flow, redirectUri: string, env = process.env): string {
  const client = clientOf(f.provider, env);
  if (!client) throw new ProviderError("unavailable");
  const e = endpoints(env);
  const url = new URL(f.provider === "github" ? e.githubAuthorize : e.googleAuthorize);
  const q = url.searchParams;
  q.set("client_id", client.id);
  q.set("redirect_uri", redirectUri);
  q.set("state", f.state);
  if (f.provider === "github") {
    q.set("code_challenge", createHash("sha256").update(f.verifier).digest("base64url"));
    q.set("code_challenge_method", "S256");
    q.set("prompt", "select_account");
    return url.href;
  }
  q.set("response_type", "code");
  q.set("scope", SCOPES[f.provider]);
  q.set("access_type", "offline");
  q.set("prompt", "consent"); // a refresh token is only returned with consent
  if (f.provider === "google_drive") {
    // Google's own picker, inside the consent flow: no Google script runs in this app.
    q.set("trigger_onepick", "true");
    q.set("allow_multiple", "true");
    q.set("mimetypes", "application/vnd.google-apps.document,text/plain,text/markdown,application/pdf");
  }
  return url.href;
}

type TokenReply = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };

async function tokenCall(provider: Provider, params: Record<string, string>, env = process.env): Promise<{ tokens: Tokens; scopes: string[] }> {
  const client = clientOf(provider, env);
  if (!client) throw new ProviderError("unavailable");
  const e = endpoints(env);
  const r = await request(provider === "github" ? e.githubToken : e.googleToken, {
    method: "POST", maxBytes: 50_000,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...params }).toString(),
  });
  if (r.status === 429 || r.status >= 500) check(r);
  // GitHub reports a refused exchange in the body of a 200 answer.
  const t = json<TokenReply>(r);
  if (t.error || !t.access_token) throw new ProviderError("reauth");
  return {
    tokens: { access: t.access_token, refresh: t.refresh_token ?? null, expiresAt: t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null },
    scopes: (t.scope ?? "").split(/[ ,]+/).filter(Boolean),
  };
}

export const exchange = (f: Flow, code: string, redirectUri: string, env = process.env) =>
  tokenCall(f.provider, { grant_type: "authorization_code", code, redirect_uri: redirectUri, ...(f.provider === "github" ? { code_verifier: f.verifier } : {}) }, env);

/** GitHub returns a new refresh token each time (the old one dies at once); Google keeps the first. */
export async function refresh(provider: Provider, refreshToken: string, env = process.env): Promise<Tokens> {
  const { tokens } = await tokenCall(provider, { grant_type: "refresh_token", refresh_token: refreshToken }, env);
  return { ...tokens, refresh: tokens.refresh ?? refreshToken };
}

/** Asks the provider to forget the authorization. True only when it said so. */
export async function revoke(provider: Provider, t: Tokens, env = process.env): Promise<boolean> {
  const client = clientOf(provider, env);
  if (!client) return false;
  const e = endpoints(env);
  try {
    const r = provider === "github"
      ? await request(`${e.githubApi}/applications/${encodeURIComponent(client.id)}/grant`, {
          method: "DELETE", body: JSON.stringify({ access_token: t.access }),
          headers: { Authorization: `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString("base64")}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "X-GitHub-Api-Version": GITHUB_API_VERSION },
        })
      : await request(e.googleRevoke, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t.refresh ?? t.access }).toString() });
    return r.status >= 200 && r.status < 300;
  } catch {
    return false;
  }
}
export const GITHUB_API_VERSION = "2026-03-10";
