import "server-only";
import { knowledgeAt, type Ctx } from "@/lib/memory/service";
import type { McpRequestRow, MemoryKind } from "@/lib/supabase/types";

/** What the owner sees about outside access: what is shared, with whom, and what was read. */
export type ShareItem = { id: string; title: string; kind: MemoryKind; shared: boolean };
export type AppRead = { id: string; at: string; tool: McpRequestRow["tool"]; outcome: McpRequestRow["outcome"]; sent: number; kept: number; items: { id: string; title: string }[] };
export type ExternalApp = { id: string; name: string; host: string; scopes: string[]; since: string; expires: string; lastUsed: string | null; ended: boolean; reads: AppRead[] };
export type External = { items: ShareItem[]; privateCount: number; apps: ExternalApp[]; demo: boolean; shareNew: boolean };

const READS = 30;

export async function externalAccess(ctx: Ctx): Promise<External> {
  const [rows, flags, grants, profile] = await Promise.all([
    knowledgeAt(ctx),
    ctx.db.from("memories").select("id, ai_access, external_access").or("ai_access.eq.private,external_access.eq.shared"),
    ctx.db.from("mcp_grants").select("*").order("created_at", { ascending: false }).limit(20),
    ctx.db.from("profiles").select("is_demo, share_new").eq("user_id", ctx.user.id).maybeSingle(),
  ]);
  if (flags.error || grants.error) throw new Error("outside access could not be loaded");
  const flag = new Map(flags.data.map((m) => [m.id, m]));
  // Items shared but not valid today (a finished plan, an earlier role) are still read by questions about the past,
  // so they are listed too, by the last title they had.
  const today = new Set(rows.map((r) => r.memory_id));
  const past = flags.data.filter((m) => m.external_access === "shared" && !today.has(m.id)).map((m) => m.id);
  const older: { memory_id: string; title: string | null; kind: MemoryKind }[] = [];
  for (let i = 0; i < past.length; i += 50) {
    const r = await ctx.db.from("memory_versions").select("memory_id, title, memories!inner(kind)").in("memory_id", past.slice(i, i + 50)).is("redacted_at", null).order("version_no", { ascending: false }).limit(1000);
    if (r.error) throw new Error("outside access could not be loaded");
    for (const v of r.data) older.push({ memory_id: v.memory_id, title: v.title, kind: (v.memories as unknown as { kind: MemoryKind }).kind });
  }
  const titles = new Map<string, string>();
  const items: ShareItem[] = [];
  const hidden = new Set<string>();
  for (const r of [...rows, ...older]) {
    if (titles.has(r.memory_id) || !r.title) continue;
    titles.set(r.memory_id, r.title);
    if (flag.get(r.memory_id)?.ai_access === "private") hidden.add(r.memory_id);
    else items.push({ id: r.memory_id, title: r.title, kind: r.kind, shared: flag.get(r.memory_id)?.external_access === "shared" });
  }
  const reads = await Promise.all(grants.data.map((g) => ctx.db.from("mcp_requests").select("id, tool, outcome, items, sent, kept, created_at").eq("grant_id", g.id).order("created_at", { ascending: false }).limit(READS)));
  if (reads.some((r) => r.error)) throw new Error("outside access could not be loaded");
  const now = Date.now();
  return {
    items: items.sort((a, b) => Number(b.shared) - Number(a.shared) || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title, "ar")),
    privateCount: hidden.size,
    demo: profile.data?.is_demo ?? false,
    shareNew: profile.data?.share_new ?? false,
    apps: grants.data.map((g, i) => ({
      id: g.id, name: g.client_name, host: g.client_host, scopes: g.scopes, since: g.created_at, expires: g.expires_at, lastUsed: g.last_used_at,
      ended: g.revoked_at !== null || Date.parse(g.expires_at) <= now,
      reads: (reads[i].data ?? []).map((r) => ({ id: r.id, at: r.created_at, tool: r.tool, outcome: r.outcome, sent: r.sent, kept: r.kept, items: r.items.flatMap((id) => (titles.has(id) ? [{ id, title: titles.get(id)! }] : [])) })),
    })),
  };
}

export async function sharedCount(ctx: Ctx): Promise<number> {
  const { count, error } = await ctx.db.from("memories").select("id", { count: "exact", head: true }).eq("external_access", "shared");
  if (error) throw new Error("shared items could not be counted");
  return count ?? 0;
}

/** Items closed to AI stay closed: the filter says so here and a trigger enforces it in the database. */
export async function setShared(ctx: Ctx, ids: string[], shared: boolean): Promise<boolean> {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await ctx.db.from("memories").update({ external_access: shared ? "shared" : "closed" }).in("id", ids.slice(i, i + 100)).eq("ai_access", "allowed");
    if (error) return false;
  }
  return true;
}
