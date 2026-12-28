import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { locate, Proposer } from "@/lib/connectors/proposer";
import { fingerprint } from "@/lib/connectors/text";
import { intakeConnected } from "@/lib/ingest/service";
import type { McpSubmissionRow } from "@/lib/supabase/types";
import { judge, readSent } from "./submissions";

/**
 * Turns what outside tools sent into proposals, in the owner's session and by code only. Safe to stop:
 * a suggestion taken by a run that died is taken again after five minutes, and is then recognised as a repeat of the
 * proposal it already made.
 */
const PER_RUN = 40;
const STALE_MS = 5 * 60_000;
const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function receive(ctx: Ctx): Promise<{ proposed: number }> {
  const db = ctx.db;
  const now = new Date().toISOString();
  await db.from("mcp_submissions").update({ state: "new", claimed_at: null }).eq("state", "working").lt("claimed_at", new Date(Date.now() - STALE_MS).toISOString());
  const { data: waiting } = await db.from("mcp_submissions").select("id").eq("state", "new").order("created_at").limit(PER_RUN);
  if (!waiting?.length) return { proposed: 0 };
  // Two open windows: each suggestion is taken by one of them.
  const { data: mine, error } = await db.from("mcp_submissions").update({ state: "working", claimed_at: now }).in("id", waiting.map((w) => w.id)).eq("state", "new").select("*");
  if (error || !mine?.length) return { proposed: 0 };

  const out = new Proposer(ctx, now);
  const [grants, earlier, shared] = await Promise.all([
    db.from("mcp_grants").select("id, client_name").in("id", [...new Set(mine.map((m) => m.grant_id))]),
    db.from("proposals").select("payload, edited_payload").eq("type", "memory").in("status", ["pending", "rejected"]).is("redacted_at", null).order("created_at", { ascending: false }).limit(500),
    db.from("memories").select("id").eq("external_access", "shared").in("id", mine.map((m) => m.about).filter((x): x is string => x !== null)),
    out.load(),
  ]);
  if (grants.error || earlier.error || shared.error) throw new Error("suggestions could not be compared");
  const seen = earlier.data.map((p) => (p.edited_payload ?? p.payload) as Record<string, unknown>).map((p) => ({ kind: str(p.kind), title: str(p.title), content: str(p.content) }));
  // A tool may only name items that it was allowed to see; any other id is ignored without a word.
  const visible = new Set(shared.data.map((m) => m.id));
  const existing = [...out.memories.values()];
  let proposed = 0;

  for (const grant of grants.data) {
    out.batchId = null;
    out.from = { name: grant.client_name, batchTitle: `${grant.client_name} · من محادثاتك` };
    for (const m of mine.filter((x) => x.grant_id === grant.id).sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      const outcome = await one(m, grant.client_name);
      if (outcome === "proposed" || outcome === "change") proposed++;
      await db.from("mcp_submissions").update({ state: "done", outcome, kind: null, title: null, content: null, quote: null, about: null }).eq("id", m.id);
    }
  }
  return { proposed };

  async function one(m: McpSubmissionRow, tool: string): Promise<NonNullable<McpSubmissionRow["outcome"]>> {
    const r = readSent(m, tool, now);
    if (!r) return "refused";
    const s = r.statement;
    const named = m.about && visible.has(m.about) ? out.memories.get(out.survivor(m.about)) ?? null : null;
    const j = judge(s, fingerprint(s), named, existing, seen, now);
    if (!j.decision) return j.outcome;
    const src = await intakeConnected(ctx, r.text, r.sourceTitle, { provider: "ai_tool", connectionId: null, url: null, aiAccess: r.closed ? "private" : "allowed" });
    if (!src.ok) throw new Error("the original could not be stored");
    const { data: chunks } = await db.from("source_chunks").select("id, content").eq("source_id", src.sourceId).order("idx").limit(100);
    const quote = locate(chunks ?? [], s.quote);
    if (!quote) throw new Error("the original could not be read back"); // nothing is proposed without its evidence
    const id = await out.propose(s, j.decision, src.sourceId, quote, { basis: r.basis, tool });
    if (j.outcome === "proposed") await out.nameLinks(s, id, src.sourceId, quote);
    seen.push({ kind: s.kind, title: s.title, content: s.content });
    return j.outcome;
  }
}
