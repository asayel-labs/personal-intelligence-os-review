import "server-only";
import { randomUUID } from "node:crypto";
import type { Ctx } from "@/lib/memory/service";
import { deleteSource } from "@/lib/ingest/service";
import type { ConnectionRow, EpistemicStatus, Json, SyncRunRow } from "@/lib/supabase/types";
import { available, installUrl, SCOPES, simulator } from "./config";
import * as github from "./github";
import * as calendar from "./google-calendar";
import * as drive from "./google-drive";
import { exchange, revoke, type Flow } from "./oauth";
import { sealTokens, tokensForRevocation, withToken } from "./tokens";
import { leaving, type Held, type Leaving } from "./leaving";
import { ProviderError, PROVIDERS, type Choice, type Provider } from "./types";

/** «مصادر المعرفة» — reads and owner actions. Everything runs as the signed-in owner under RLS. */

export const MAX_RESOURCES = 20;
export const AUTO_SYNC_HOURS = 24;
const ARRIVALS = 12;
const text = (v: Json | null, key: string) => (v && typeof v === "object" && !Array.isArray(v) && typeof v[key] === "string" ? v[key] : null);
const clients = { github, google_calendar: calendar, google_drive: drive } as const;

export type StreamRun = { id: string; status: SyncRunRow["status"]; startedAt: string; counts: Record<string, number>; error: string | null; trigger: SyncRunRow["trigger"] };
export type Stream = {
  provider: Provider;
  id: string;
  label: string;
  status: ConnectionRow["status"];
  aiAccess: "allowed" | "private";
  lastSyncedAt: string | null;
  retryAt: string | null;
  lastError: string | null;
  resources: { id: string; name: string; url: string | null; gone: boolean; error: string | null }[];
  accepted: number;
  pending: number;
  runs: StreamRun[];
  /** Old enough for the daily reading, and allowed to run now. */
  due: boolean;
};
export type Overview = { streams: Stream[]; providers: { provider: Provider; available: boolean }[]; simulated: boolean; demo: boolean; installUrl: string | null; batches: string[]; /** Something an outside tool sent waits to be read. */ sent: boolean; arrivals: Arrival[]; /** What each outside tool sent, by its name. */ tools: Record<string, { accepted: number; pending: number }> };
/** One decided item that came from outside: what it was, where it came from, what was decided. */
export type Received = { id: string; status: "approved" | "rejected"; title: string; kind: string | null; from: string; at: string; memoryId: string | null };
/** Knowledge that came in and was approved, newest first. */
export type Arrival = { id: string; memoryId: string; title: string; how: "new" | "update" | "correct"; from: string; at: string };

export async function overview(ctx: Ctx): Promise<Overview> {
  const db = ctx.db;
  const [conns, resources, runs, pending, accepted, profile, sent, latest] = await Promise.all([
    db.from("connections").select("*").order("created_at"),
    db.from("connection_resources").select("id, connection_id, name, url, gone_at, last_error").order("name").limit(500),
    db.from("sync_runs").select("*").order("started_at", { ascending: false }).limit(100),
    db.from("proposals").select("id, batch_id, payload, sources(connection_id)").eq("origin", "connector").eq("status", "pending").is("redacted_at", null).limit(500),
    db.from("proposals").select("id, payload, sources(connection_id)").eq("origin", "connector").eq("status", "approved").limit(1000),
    db.from("profiles").select("is_demo").eq("user_id", ctx.user.id).maybeSingle(),
    db.from("mcp_submissions").select("id").neq("state", "done").limit(1),
    db.from("proposals").select("id, type, payload, edited_payload, applied, decided_at, sources(title)").eq("origin", "connector").eq("status", "approved").in("type", ["memory", "version"]).is("redacted_at", null).order("decided_at", { ascending: false }).limit(ARRIVALS),
  ]);
  if (conns.error || resources.error || runs.error || pending.error || accepted.error || sent.error || latest.error) throw new Error("streams could not be loaded");
  // An item deleted since then is left out: its page is gone.
  const came = latest.data.map((p) => ({ p, memoryId: text(p.applied, "memory_id") ?? text(p.payload, "memory_id") })).filter((x): x is typeof x & { memoryId: string } => x.memoryId !== null);
  const { data: alive, error: unread } = came.length ? await db.from("memories").select("id").in("id", came.map((x) => x.memoryId)) : { data: [], error: null };
  if (unread) throw new Error("streams could not be loaded");
  const there = new Set((alive ?? []).map((m) => m.id));
  const from = (rows: { sources: unknown }[], id: string) => rows.filter((r) => (r.sources as { connection_id: string | null } | null)?.connection_id === id).length;
  const tools: Overview["tools"] = {};
  for (const [rows, k] of [[accepted.data, "accepted"], [pending.data, "pending"]] as const) for (const r of rows) {
    const name = text(r.payload, "tool");
    if (name) (tools[name] ??= { accepted: 0, pending: 0 })[k]++;
  }
  const now = Date.now();
  const streams = (conns.data ?? []).map((c): Stream => {
    const mine = (runs.data ?? []).filter((r) => r.connection_id === c.id);
    const followed = (resources.data ?? []).filter((r) => r.connection_id === c.id);
    const last = mine[0] ? Date.parse(mine[0].started_at) : 0;
    return {
      provider: c.provider, id: c.id, label: c.account_label, status: c.status, aiAccess: c.ai_access === "allowed" ? "allowed" : "private",
      lastSyncedAt: c.last_synced_at, retryAt: c.retry_at && Date.parse(c.retry_at) > now ? c.retry_at : null, lastError: c.last_error,
      resources: followed.map((r) => ({ id: r.id, name: r.name, url: r.url, gone: r.gone_at !== null, error: r.last_error })),
      accepted: from(accepted.data ?? [], c.id), pending: from(pending.data ?? [], c.id),
      runs: mine.slice(0, 5).map((r) => ({ id: r.id, status: r.status, startedAt: r.started_at, counts: r.counts as Record<string, number>, error: r.error_code, trigger: r.trigger })),
      due: c.status === "active" && followed.length > 0 && now - last > AUTO_SYNC_HOURS * 3_600_000 && !(c.retry_at && Date.parse(c.retry_at) > now),
    };
  });
  return {
    sent: sent.data.length > 0, tools,
    arrivals: came.filter((x) => there.has(x.memoryId)).map(({ p, memoryId }): Arrival => {
      const shown = p.edited_payload ?? p.payload;
      return { id: p.id, memoryId, title: text(shown, "title") ?? "", how: p.type === "memory" ? "new" : text(shown, "change_type") === "correct" ? "correct" : "update", from: (p.sources as unknown as { title: string } | null)?.title ?? "", at: p.decided_at! };
    }),
    streams, simulated: simulator() !== null, demo: profile.data?.is_demo === true, installUrl: installUrl(),
    providers: PROVIDERS.map((provider) => ({ provider, available: available(provider) })),
    batches: [...new Set((pending.data ?? []).map((p) => p.batch_id).filter((b): b is string => b !== null))],
  };
}

/** The log of what came from outside and was decided, newest first. An item deleted since keeps its line without a link. */
export async function received(ctx: Ctx, limit = 40): Promise<Received[]> {
  const { data, error } = await ctx.db.from("proposals").select("id, type, status, payload, edited_payload, applied, decided_at, created_at, sources(title)")
    .eq("origin", "connector").in("status", ["approved", "rejected"]).in("type", ["memory", "version", "retraction"]).is("redacted_at", null).order("decided_at", { ascending: false }).limit(limit);
  if (error) throw new Error("the log could not be loaded");
  const ids = data.map((p) => text(p.applied, "memory_id") ?? text(p.payload, "memory_id"));
  const known = [...new Set(ids.filter((x): x is string => x !== null))];
  const { data: alive, error: unread } = known.length ? await ctx.db.from("memories").select("id").in("id", known) : { data: [], error: null };
  if (unread) throw new Error("the log could not be loaded");
  const there = new Set((alive ?? []).map((m) => m.id));
  return data.map((p, i) => ({
    id: p.id, status: p.status as "approved" | "rejected", title: text(p.edited_payload ?? p.payload, "title") ?? "", kind: p.type === "memory" ? text(p.edited_payload ?? p.payload, "kind") : null,
    from: text(p.payload, "tool") ?? (p.sources as unknown as { title: string } | null)?.title ?? "", at: p.decided_at ?? p.created_at,
    memoryId: ids[i] && there.has(ids[i]) ? ids[i] : null,
  }));
}

async function connection(ctx: Ctx, id: string): Promise<ConnectionRow> {
  const { data } = await ctx.db.from("connections").select("*").eq("id", id).maybeSingle();
  if (!data) throw new ProviderError("not_found");
  return data as ConnectionRow;
}

/** The provider's answer to a sign-in: exchange it, name the account, keep the tokens encrypted. */
export async function connect(ctx: Ctx, flow: Flow, code: string, redirectUri: string, picked: string[]): Promise<string> {
  const { tokens, scopes } = await exchange(flow, code, redirectUri);
  let id: string;
  try {
    // Google lets a person untick a permission: without all of them the stream cannot work.
    const wanted = SCOPES[flow.provider].split(" ").filter(Boolean);
    if (wanted.some((s) => !scopes.includes(s))) throw new ProviderError("forbidden");
    const who = await clients[flow.provider].account(tokens.access);
    const { data: existing } = await ctx.db.from("connections").select("id").eq("provider", flow.provider).eq("account_id", who.id).maybeSingle();
    id = existing?.id ?? randomUUID();
    const s = sealTokens(id, ctx.user.id, tokens);
    const { error } = await ctx.db.rpc("save_connection", { p_id: id, p_provider: flow.provider, p_account_id: who.id, p_account_label: who.label, p_scopes: scopes, p_ciphertext: s.ciphertext, p_key_version: s.keyVersion });
    if (error) throw new ProviderError("unavailable");
  } catch (e) {
    await revoke(flow.provider, tokens); // nothing was kept: leave no open access behind
    throw e;
  }
  // The connection is saved: a failure from here on must not revoke the access it now depends on.
  if (flow.provider === "google_drive" && picked.length) await follow(ctx, id, await drive.describe(tokens.access, picked.slice(0, MAX_RESOURCES)), false);
  return id;
}

/** What this account can offer, straight from the provider, with what is already followed. */
export async function choices(ctx: Ctx, id: string): Promise<(Choice & { followed: boolean })[]> {
  const c = await connection(ctx, id);
  const { data } = await ctx.db.from("connection_resources").select("external_id, name, url").eq("connection_id", id);
  const followed = new Set((data ?? []).map((r) => r.external_id));
  if (c.provider === "google_drive") return (data ?? []).map((r) => ({ externalId: r.external_id, name: r.name, url: r.url, note: null, followed: true }));
  const list = await withToken(ctx, id, c.provider, clients[c.provider].choices);
  return list.map((x) => ({ ...x, followed: followed.has(x.externalId) }));
}

/** Sets what a stream follows. `replace`: anything left out is no longer followed. Names come from the provider, never the browser. */
async function follow(ctx: Ctx, id: string, wanted: { externalId: string; name: string; url: string | null }[], replace: boolean) {
  const { data: rows, error } = await ctx.db.from("connection_resources").select("id, external_id").eq("connection_id", id);
  if (error) throw new ProviderError("unavailable");
  const have = new Set((rows ?? []).map((r) => r.external_id));
  const keep = new Set(wanted.map((w) => w.externalId));
  const drop = replace ? (rows ?? []).filter((r) => !keep.has(r.external_id)) : [];
  if (drop.length) await unfollow(ctx, drop.map((r) => r.id));
  const add = wanted.filter((w) => !have.has(w.externalId)).slice(0, MAX_RESOURCES - (have.size - drop.length));
  if (add.length) {
    const ins = await ctx.db.from("connection_resources").insert(add.map((w) => ({ user_id: ctx.user.id, connection_id: id, external_id: w.externalId, name: w.name, url: w.url })));
    if (ins.error) throw new ProviderError("unavailable");
  }
}

/** Stops following: what still waited for approval is withdrawn, what was approved stays. */
async function unfollow(ctx: Ctx, resourceIds: string[]) {
  const { data } = await ctx.db.from("external_items").select("proposal_id").in("resource_id", resourceIds).not("proposal_id", "is", null).limit(1000);
  await withdraw(ctx, (data ?? []).map((i) => i.proposal_id!));
  const { error } = await ctx.db.from("connection_resources").delete().in("id", resourceIds);
  if (error) throw new ProviderError("unavailable");
}

async function withdraw(ctx: Ctx, proposalIds: string[]) {
  const { data } = proposalIds.length ? await ctx.db.from("proposals").select("id, batch_id").in("id", proposalIds).eq("status", "pending") : { data: [] };
  for (const batch of new Set((data ?? []).map((p) => p.batch_id).filter((b): b is string => b !== null))) {
    const mine = (data ?? []).filter((p) => p.batch_id === batch).map((p) => p.id);
    const { data: links } = await ctx.db.from("proposals").select("id, payload").eq("batch_id", batch).eq("status", "pending").eq("type", "link");
    const deps = (links ?? []).filter((l) => mine.some((m) => JSON.stringify(l.payload).includes(m))).map((l) => l.id);
    await ctx.db.rpc("reject_batch", { p_batch_id: batch, p_only: [...mine, ...deps] });
  }
}

export async function setFollowed(ctx: Ctx, id: string, externalIds: string[]) {
  const offered = await choices(ctx, id);
  await follow(ctx, id, offered.filter((c) => externalIds.includes(c.externalId)).slice(0, MAX_RESOURCES), true);
}

export async function setPaused(ctx: Ctx, id: string, paused: boolean): Promise<boolean> {
  const { data, error } = await ctx.db.from("connections").update({ status: paused ? "paused" : "active" }).eq("id", id).eq("status", paused ? "active" : "paused").select("id");
  return !error && Boolean(data?.length);
}

/**
 * AI processing for a whole stream. Closing it closes everything that came through it, at once.
 * Opening it opens the stored originals and what comes next; items already in the owner's knowledge
 * stay private until each is opened on its own page.
 */
export async function setStreamAi(ctx: Ctx, id: string, access: "allowed" | "private"): Promise<boolean> {
  const set = await ctx.db.from("connections").update({ ai_access: access }).eq("id", id).select("id");
  if (set.error || !set.data?.length) return false;
  const src = await ctx.db.from("sources").update({ ai_access: access }).eq("connection_id", id);
  if (src.error) return false;
  if (access === "allowed") return true;
  const ids: string[] = [];
  for (let at = 0; ; at += 1000) {
    const { data, error } = await ctx.db.from("memory_versions").select("id, memory_id, sources!inner(connection_id)").eq("sources.connection_id", id).order("id").range(at, at + 999);
    if (error) return false;
    ids.push(...(data ?? []).map((v) => v.memory_id));
    if ((data ?? []).length < 1000) break;
  }
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 100) {
    const { error } = await ctx.db.from("memories").update({ ai_access: "private" }).in("id", unique.slice(i, i + 100));
    if (error) return false;
  }
  return true;
}

const isGoogle = (p: Provider) => p !== "github";
const ENDED = "فُصل حساب Google";

/** Every version of every item this connection wrote to. */
async function held(ctx: Ctx, id: string): Promise<Leaving[]> {
  const mine = new Set<string>();
  for (let at = 0; ; at += 1000) {
    const { data, error } = await ctx.db.from("memory_versions").select("id, memory_id, sources!inner(connection_id)").eq("sources.connection_id", id).order("id").range(at, at + 999);
    if (error) throw new ProviderError("unavailable");
    data.forEach((v) => mine.add(v.memory_id));
    if (data.length < 1000) break;
  }
  // An original deleted by hand leaves its item behind: the followed thing still says where it came from.
  const linked = new Set<string>();
  for (let at = 0; ; at += 1000) {
    const { data, error } = await ctx.db.from("external_items").select("id, memory_id").eq("connection_id", id).not("memory_id", "is", null).order("id").range(at, at + 999);
    if (error) throw new ProviderError("unavailable");
    data.forEach((x) => { linked.add(x.memory_id!); mine.add(x.memory_id!); });
    if (data.length < 1000) break;
  }
  const all = [...mine]; const versions: Held[] = [];
  for (let i = 0; i < all.length; i += 50) {
    for (let at = 0; ; at += 1000) {
      const { data, error } = await ctx.db.from("memory_versions").select("id, memory_id, version_no, title, content, epistemic_status, valid_from, valid_to, sys_to, retracted, redacted_at, origin, source_deleted, sources(connection_id)").in("memory_id", all.slice(i, i + 50)).order("id").range(at, at + 999);
      if (error) throw new ProviderError("unavailable");
      versions.push(...data.map((v): Held => ({
        id: v.id, memoryId: v.memory_id, no: v.version_no, title: v.title, content: v.content, epistemic: v.epistemic_status, validFrom: v.valid_from, validTo: v.valid_to,
        current: v.sys_to === null, retracted: v.retracted, redacted: v.redacted_at !== null,
        theirs: (v.sources as unknown as { connection_id: string | null } | null)?.connection_id === id || (v.source_deleted && v.origin === "connector" && linked.has(v.memory_id)),
      })));
      if (data.length < 1000) break;
    }
  }
  return leaving(versions);
}

export type Effect = { items: { id: string; title: string; what: Leaving["what"] }[]; originals: number; waiting: number; /** Another Google service still uses the same permission. */ shared: boolean };

/** What disconnecting would do, said before it is done. Changes nothing. */
export async function effectOf(ctx: Ctx, id: string): Promise<Effect> {
  const c = await connection(ctx, id);
  const [items, originals, waiting, shared] = await Promise.all([
    held(ctx, id),
    ctx.db.from("sources").select("id", { count: "exact", head: true }).eq("connection_id", id),
    ctx.db.from("proposals").select("id, sources!inner(connection_id)", { count: "exact", head: true }).eq("sources.connection_id", id).eq("status", "pending"),
    othersAt(ctx, c),
  ]);
  if (originals.error || waiting.error) throw new ProviderError("unavailable");
  return { items: items.map((x) => ({ id: x.memoryId, title: x.title, what: x.what })), originals: originals.count ?? 0, waiting: waiting.count ?? 0, shared };
}

/** Google ends every service of the app at once: it is told only when the last one goes. */
async function othersAt(ctx: Ctx, c: ConnectionRow): Promise<boolean> {
  if (!isGoogle(c.provider)) return false;
  const { data, error } = await ctx.db.from("connections").select("id").neq("id", c.id).neq("provider", "github").neq("status", "disconnected").limit(1);
  if (error) throw new ProviderError("unavailable");
  return data.length > 0;
}

export type Disconnected = { ok: boolean; /** The provider confirmed it. */ revoked: boolean; /** Left in place for another Google service. */ shared: boolean; /** Sources removed; null when they were kept. */ removed: number | null; /** Something changed since the effect was shown: nothing was done. */ changed?: boolean };

/** Removes the service's words from knowledge. `kept`: items the owner decided to hold on to as their own. */
async function forget(ctx: Ctx, items: Leaving[], kept: Set<string>) {
  const done = (r: { error: unknown }) => { if (r.error) throw new ProviderError("unavailable"); };
  for (const x of items) {
    if (x.what === "gone" && !(kept.has(x.memoryId) && x.keep.length)) {
      done(await ctx.db.rpc("delete_memory", { p_memory_id: x.memoryId }));
      continue;
    }
    for (const r of x.what === "gone" ? x.keep : x.restate) {
      done(await ctx.db.rpc("record_change", { p_memory_id: x.memoryId, p_change_type: "correct", p_title: r.title, p_content: r.content, p_valid_from: r.validFrom, ...(r.validTo ? { p_valid_to: r.validTo } : {}), p_reason: ENDED, p_epistemic: r.epistemic as EpistemicStatus }));
    }
    for (const v of x.erase) done(await ctx.db.rpc("redact_version", { p_version_id: v }));
  }
}

/**
 * Our access ends first and for certain; then the provider is told; then what was imported is deleted.
 * For Google that last step is not a choice: `seen` is what the owner was shown, `keep` what they hold on to.
 */
export async function disconnect(ctx: Ctx, id: string, how: { removeImported: boolean; keep: string[]; seen: string[] }): Promise<Disconnected> {
  const c = await connection(ctx, id);
  const google = isGoogle(c.provider);
  const items = google ? await held(ctx, id) : [];
  const seen = new Set(how.seen);
  if (items.some((x) => !seen.has(x.memoryId))) return { ok: false, revoked: false, shared: false, removed: null, changed: true };
  const shared = await othersAt(ctx, c);
  const tokens = c.status === "disconnected" ? null : await tokensForRevocation(ctx, id, c.provider);
  const { error } = await ctx.db.rpc("disconnect_connection", { p_id: id });
  if (error) return { ok: false, revoked: false, shared, removed: null };
  const revoked = tokens && !shared ? await revoke(c.provider, tokens) : false;
  if (!google && !how.removeImported) return { ok: true, revoked, shared, removed: null };

  let removed = 0;
  try {
    if (google) {
      // Relations read from the service go with it; those between the owner's own items stay.
      const links = await ctx.db.rpc("forget_connection_links", { p_id: id });
      if (links.error) throw new ProviderError("unavailable");
      await forget(ctx, items, new Set(how.keep));
    }
    const { data: followed } = await ctx.db.from("external_items").select("proposal_id").eq("connection_id", id).not("proposal_id", "is", null).limit(5000);
    const pids = (followed ?? []).map((i) => i.proposal_id!);
    for (let i = 0; i < pids.length; i += 100) await withdraw(ctx, pids.slice(i, i + 100));
    for (;;) {
      const { data: sources, error: unread } = await ctx.db.from("sources").select("id").eq("connection_id", id).limit(50);
      if (unread) throw new ProviderError("unavailable");
      if (!sources.length) break;
      const results = await Promise.all(sources.map((s) => deleteSource(ctx, s.id)));
      removed += results.filter((r) => r.ok).length;
      if (results.some((r) => !r.ok)) throw new ProviderError("unavailable");
    }
    const last = await ctx.db.from("connections").delete().eq("id", id);
    if (last.error) throw new ProviderError("unavailable");
  } catch {
    return { ok: false, revoked, shared, removed }; // the connection row stays, so the rest can be finished
  }
  return { ok: true, revoked, shared, removed };
}
