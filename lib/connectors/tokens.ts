import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { keyRing } from "./config";
import { open, seal, tokenBinding } from "./crypto";
import { refresh, type Tokens } from "./oauth";
import { ProviderError, type Provider } from "./types";

// The only place that turns a stored secret into a token. Tokens live in memory for one request.

type Stored = { tokens: Tokens; version: number };

async function load(ctx: Ctx, id: string): Promise<Stored> {
  const ring = keyRing();
  if (!ring) throw new ProviderError("unavailable");
  const { data, error } = await ctx.db.rpc("connection_secret", { p_id: id });
  if (error) throw new ProviderError("unavailable");
  const row = data?.[0];
  const plain = row && open(ring, { ciphertext: row.ciphertext, keyVersion: row.key_version }, tokenBinding(id, ctx.user.id));
  if (!row || !plain) throw new ProviderError("reauth");
  return { tokens: JSON.parse(plain) as Tokens, version: row.version };
}

export function sealTokens(connectionId: string, userId: string, t: Tokens) {
  const ring = keyRing();
  if (!ring) throw new ProviderError("unavailable");
  return seal(ring, JSON.stringify(t), tokenBinding(connectionId, userId));
}

const expiring = (t: Tokens) => t.expiresAt !== null && Date.parse(t.expiresAt) < Date.now() + 60_000;

/**
 * A usable access token. One request refreshes at a time (refresh tokens may be single-use); the others
 * wait for its result. `rejected`: the token the provider just refused, so an early revocation is noticed.
 */
async function accessToken(ctx: Ctx, id: string, provider: Provider, rejected?: string): Promise<string> {
  for (let i = 0; i < 24; i++) {
    const { tokens, version } = await load(ctx, id);
    if (!expiring(tokens) && tokens.access !== rejected) return tokens.access;
    if (!tokens.refresh) throw new ProviderError("reauth");
    const { data: mine, error } = await ctx.db.rpc("claim_secret_refresh", { p_id: id, p_version: version });
    if (error) throw new ProviderError("unavailable");
    if (mine) {
      const next = await refresh(provider, tokens.refresh);
      const s = sealTokens(id, ctx.user.id, next);
      const { data: saved } = await ctx.db.rpc("swap_connection_secret", { p_id: id, p_version: version, p_ciphertext: s.ciphertext, p_key_version: s.keyVersion });
      if (!saved) throw new ProviderError("reauth"); // disconnected or reconnected meanwhile: this pair is no longer ours
      return next.access;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new ProviderError("unavailable");
}

/** Runs `work` with a usable token. A token refused early (revoked, or renewed by another request) gets one more try. */
export async function withToken<T>(ctx: Ctx, id: string, provider: Provider, work: (token: string) => Promise<T>): Promise<T> {
  const token = await accessToken(ctx, id, provider);
  try {
    return await work(token);
  } catch (e) {
    if (!(e instanceof ProviderError) || e.code !== "reauth") throw e;
    return work(await accessToken(ctx, id, provider, token));
  }
}

/** What disconnecting needs to tell the provider; null when nothing usable is stored. */
export async function tokensForRevocation(ctx: Ctx, id: string, provider: Provider): Promise<Tokens | null> {
  await accessToken(ctx, id, provider).catch(() => null); // GitHub revokes by a live access token
  return (await load(ctx, id).catch(() => null))?.tokens ?? null;
}
