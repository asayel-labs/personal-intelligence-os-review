import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { todaysVersions } from "@/lib/memory/current";
import { normalizeForQuote } from "@/lib/evidence/validate";
import type { Json, ProposalType } from "@/lib/supabase/types";
import type { Current, Decision } from "./reconcile";
import { namedIn } from "./text";
import type { Statement } from "./types";

/**
 * What accounts and outside tools bring becomes proposals here, and only here: one batch for each run, each
 * proposal with its verbatim evidence. Approved knowledge is read, never written.
 */
const PAGE = 1000;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export class Proposer {
  batchId: string | null = null;
  /** Proposals made so far. */
  made = 0;
  /** Where this comes from, as the owner reads it. */
  from = { name: "", batchTitle: "" };
  memories = new Map<string, Current>();
  /** Memories the owner folded into another: what followed them follows the survivor. */
  private mergedInto = new Map<string, string>();

  constructor(private ctx: Ctx, private now: string) {}

  /** The owner's knowledge as it is today, to compare with. */
  async load() {
    const rows = [];
    for (let at = 0; ; at += PAGE) {
      const { data, error } = await this.ctx.db.from("memory_versions")
        .select("memory_id, version_no, title, content, valid_from, valid_to, sys_from, retracted, memories!inner(kind, status)")
        .is("sys_to", null).is("redacted_at", null).eq("memories.status", "active").order("id").range(at, at + PAGE - 1);
      if (error) throw new Error("knowledge could not be read");
      rows.push(...(data ?? []));
      if ((data ?? []).length < PAGE) break;
    }
    const { data: merged, error } = await this.ctx.db.from("memories").select("id, merged_into_id").eq("status", "merged").limit(PAGE);
    if (error) throw new Error("knowledge could not be read");
    for (const m of merged ?? []) if (m.merged_into_id) this.mergedInto.set(m.id, m.merged_into_id);
    // The database numbers versions per memory: the expected number is the highest, not the latest-valid one.
    const top = new Map<string, number>();
    for (const v of rows) top.set(v.memory_id, Math.max(top.get(v.memory_id) ?? 0, v.version_no));
    for (const [id, v] of todaysVersions(rows)) {
      if (v.retracted || !v.title) continue;
      const kind = (v.memories as unknown as { kind: string }).kind;
      this.memories.set(id, { memoryId: id, kind, title: v.title, content: v.content ?? "", versionNo: top.get(id)!, validFrom: v.valid_from, validTo: v.valid_to });
    }
  }

  survivor(id: string): string {
    let at = id;
    for (let i = 0; i < 10 && this.mergedInto.has(at); i++) at = this.mergedInto.get(at)!;
    return at;
  }

  private async batch(): Promise<string> {
    if (this.batchId) return this.batchId;
    const { data, error } = await this.ctx.db.from("review_batches").insert({ user_id: this.ctx.user.id, origin: "connector", title: this.from.batchTitle.slice(0, 300) }).select("id").single();
    if (error || !data) throw new Error("batch could not be created");
    return (this.batchId = data.id);
  }

  async insert(type: ProposalType, payload: Record<string, unknown>, rationale: string, sourceId: string, quote: Quote | null): Promise<string> {
    const batchId = await this.batch();
    const { data, error } = await this.ctx.db.from("proposals")
      .insert({ user_id: this.ctx.user.id, batch_id: batchId, type, origin: "connector", source_id: sourceId, payload: payload as Json, rationale }).select("id").single();
    if (error || !data) throw new Error("proposal could not be stored");
    if (quote) {
      const ev = await this.ctx.db.from("evidence").insert({ user_id: this.ctx.user.id, subject_proposal_id: data.id, cited_chunk_id: quote.chunkId, quote: quote.quote, stance: "supports" });
      if (ev.error) {
        await this.withdraw(data.id);
        throw new Error("evidence could not be stored");
      }
    }
    this.made++;
    return data.id;
  }

  propose(s: Statement, d: Extract<Decision, { do: "propose" | "change" }>, sourceId: string, quote: Quote, extra: Record<string, unknown> = {}): Promise<string> {
    const from = this.from.name;
    if (d.do === "propose") {
      return this.insert("memory", { kind: s.kind, title: s.title, content: s.content, epistemic_status: s.epistemic, valid_from: s.since, valid_to: null, reason: null, source_id: sourceId, ...extra }, `من ${from}`, sourceId, quote);
    }
    const reason = d.type === "correct" ? `صياغة أحدث لنفس المعلومة في ${from}` : `تغيّر المصدر في ${from}`;
    return this.insert("version", {
      memory_id: d.memory.memoryId, change_type: d.type, title: s.title, content: s.content, epistemic_status: s.epistemic,
      valid_from: d.validFrom, valid_to: d.type === "correct" ? d.memory.validTo : null, reason, expected_version: d.memory.versionNo, source_id: sourceId,
      // The owner may read the change the other way round; both readings carry their own dates.
      certain: d.certain,
      as_update: { valid_from: d.type === "update" ? d.validFrom : this.now, valid_to: null },
      as_correct: { valid_from: d.memory.validFrom, valid_to: d.memory.validTo },
      ...extra,
    }, reason, sourceId, quote);
  }

  link(from: string, to: { memoryId?: string; proposalId?: string }, relation: string, reason: string, sourceId: string, quote: Quote | null) {
    return this.insert("link", {
      from_memory_id: null, from_proposal_id: from, to_memory_id: to.memoryId ?? null, to_proposal_id: to.proposalId ?? null,
      relation_type: relation, reason, classification: "extracted", valid_from: null, valid_to: null,
    }, reason, sourceId, quote);
  }

  /** Links a new item to the goals, projects and plans it names. */
  async nameLinks(s: Statement, from: string, sourceId: string, quote: Quote | null, except?: string) {
    const targets = [...this.memories.values()].map((m) => ({ id: m.memoryId, kind: m.kind, title: m.title }));
    for (const t of namedIn(`${s.title} ${s.content}`, targets).filter((t) => t.id !== except).slice(0, 2)) await this.link(from, { memoryId: t.id }, "relates_to", `يذكر «${t.title}» بالاسم.`, sourceId, quote);
  }

  async withdraw(proposalId: string) {
    const { data } = await this.ctx.db.from("proposals").select("batch_id, status").eq("id", proposalId).maybeSingle();
    if (data?.status === "pending" && data.batch_id) {
      const { data: rows } = await this.ctx.db.from("proposals").select("id, payload").eq("batch_id", data.batch_id).eq("status", "pending").eq("type", "link");
      const deps = (rows ?? []).filter((l) => obj(l.payload).from_proposal_id === proposalId || obj(l.payload).to_proposal_id === proposalId).map((l) => l.id);
      await this.ctx.db.rpc("reject_batch", { p_batch_id: data.batch_id, p_only: [proposalId, ...deps] });
    }
  }
}

export type Chunk = { id: string; content: string };
export type Quote = { chunkId: string; quote: string };
/** The stored excerpt that holds a quote word for word, or nothing. */
export function locate(chunks: Chunk[], quote: string): Quote | null {
  const q = normalizeForQuote(quote);
  const hit = q.length >= 4 ? chunks.find((c) => normalizeForQuote(c.content).includes(q)) : undefined;
  return hit ? { chunkId: hit.id, quote: q } : null;
}
