import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { intakeConnected } from "@/lib/ingest/service";
import type { ConnectionResourceRow, ConnectionRow, ExternalItemRow, Json } from "@/lib/supabase/types";
import * as github from "./github";
import * as calendar from "./google-calendar";
import * as drive from "./google-drive";
import { cancelled } from "./calendar-parse";
import { locate, Proposer, type Chunk } from "./proposer";
import { decide, type Decision, type Followed } from "./reconcile";
import { fingerprint, namedIn } from "./text";
import { withToken } from "./tokens";
import { ProviderError, type Reading, type ReadContext, type Resource, type Statement } from "./types";

/**
 * One synchronisation of one connection. Code only: no model is called here, for
 * any connection. Read what changed → keep the original as a source → compare with what is known →
 * one batch of proposals. Approved knowledge is never written to; that takes the owner's approval.
 *
 * Safe to stop at any point: a resource's cursor moves last, and an item counts as handled only once
 * it points at its proposal or memory, so a broken run repeats its reading without repeating proposals.
 */

export const SYNC = { budgetMs: 45_000, proposalsPerRun: 40 } as const;
export type Counts = { read: number; unchanged: number; new: number; changed: number; corrected: number; known: number; gone: number; irrelevant: number; sensitive: number; suspicious: number; waiting: number; failed: number };
export type SyncResult = { ok: true; status: "done" | "partial" | "failed"; counts: Counts; error: string | null; batchId: string | null } | { ok: false; error: "not_found" | "inactive" | "running" | "wait" | "rate_limited" | "failed" };

const CLAIM_ERRORS: Record<string, Extract<SyncResult, { ok: false }>["error"]> = { P0002: "not_found", "55000": "inactive", "55P03": "running", "53400": "wait", "54000": "rate_limited" };
const PROVIDER_NAME = { github: "GitHub", google_calendar: "Google Calendar", google_drive: "Google Drive" } as const;
const PAGE = 1000;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export async function syncConnection(ctx: Ctx, connectionId: string, trigger: "manual" | "auto"): Promise<SyncResult> {
  const { data: runId, error } = await ctx.db.rpc("claim_sync", { p_connection_id: connectionId, p_trigger: trigger });
  if (error || !runId) return { ok: false, error: CLAIM_ERRORS[error?.code ?? ""] ?? "failed" };
  const counts: Counts = { read: 0, unchanged: 0, new: 0, changed: 0, corrected: 0, known: 0, gone: 0, irrelevant: 0, sensitive: 0, suspicious: 0, waiting: 0, failed: 0 };
  const run = new Run(ctx, connectionId, counts);
  let code: string | null = null;
  let retryAt: string | null = null;
  let complete = false;
  try {
    complete = await run.all();
    code = run.lastError;
  } catch (e) {
    code = e instanceof ProviderError ? e.code : "failed";
    retryAt = e instanceof ProviderError ? e.retryAt : null;
    if (code === "reauth") await ctx.db.from("connections").update({ status: "needs_reauth" }).eq("id", connectionId).in("status", ["active", "paused"]);
  }
  const handled = counts.read + counts.unchanged + counts.gone;
  const status = complete && !counts.failed ? "done" : handled ? "partial" : "failed";
  await ctx.db.rpc("finish_sync", { p_run_id: runId, p_status: status, p_counts: counts as unknown as Json, p_error: code ?? undefined, p_batch_id: run.batchId ?? undefined, p_retry_at: retryAt ?? undefined });
  return { ok: true, status, counts, error: code, batchId: run.batchId };
}

class Run {
  lastError: string | null = null;
  private started = Date.now();
  private now = new Date().toISOString();
  private aiAccess: "allowed" | "private" = "private";
  private out: Proposer;

  constructor(private ctx: Ctx, private id: string, private counts: Counts) {
    this.out = new Proposer(ctx, this.now);
  }
  get batchId() {
    return this.out.batchId;
  }

  /** True when every followed resource was read to its end. */
  async all(): Promise<boolean> {
    const { data: c } = await this.ctx.db.from("connections").select("*").eq("id", this.id).single();
    const { data: resources, error } = await this.ctx.db.from("connection_resources").select("*").eq("connection_id", this.id).order("last_synced_at", { nullsFirst: true });
    if (!c || error) throw new Error("connection could not be read");
    this.out.from = { name: PROVIDER_NAME[c.provider], batchTitle: `${PROVIDER_NAME[c.provider]} · ${c.account_label}` };
    await this.dropOrphans();
    this.aiAccess = c.ai_access === "allowed" ? "allowed" : "private";
    await this.out.load();
    let complete = true;
    for (const r of resources ?? []) {
      if (Date.now() - this.started > SYNC.budgetMs || this.out.made >= SYNC.proposalsPerRun) {
        this.counts.waiting++;
        complete = false;
        continue;
      }
      if (!(await this.stillActive())) return false; // paused or disconnected while running
      try {
        if (!(await this.resource(c, r))) complete = false;
      } catch (e) {
        const code = e instanceof ProviderError ? e.code : "failed";
        await this.ctx.db.from("connection_resources").update({ last_error: code }).eq("id", r.id);
        if (code === "reauth" || code === "rate_limited") throw e; // concerns the whole account
        this.counts.failed++;
        this.lastError = code;
      }
    }
    return complete;
  }

  /**
   * A run that was killed between storing a proposal and noting it leaves a proposal nothing points to. It would be
   * proposed again beside itself, so it is withdrawn first. Only one run of a connection exists at a time (claim_sync).
   */
  private async dropOrphans() {
    const { data, error } = await this.ctx.db.from("proposals").select("id, sources!inner(connection_id)")
      .eq("sources.connection_id", this.id).eq("status", "pending").eq("origin", "connector").in("type", ["memory", "version"]).limit(PAGE);
    if (error) throw new Error("proposals could not be read");
    const ids = (data ?? []).map((p) => p.id);
    const noted = new Set<string>();
    for (let i = 0; i < ids.length; i += 100) {
      const r = await this.ctx.db.from("external_items").select("proposal_id").in("proposal_id", ids.slice(i, i + 100));
      if (r.error) throw new Error("items could not be read");
      for (const x of r.data ?? []) if (x.proposal_id) noted.add(x.proposal_id);
    }
    for (const id of ids) if (!noted.has(id)) await this.out.withdraw(id);
  }

  private async stillActive() {
    const { data } = await this.ctx.db.from("connections").select("status").eq("id", this.id).maybeSingle();
    return data?.status === "active";
  }

  private async items(resourceId: string): Promise<ExternalItemRow[]> {
    const out: ExternalItemRow[] = [];
    for (let at = 0; ; at += PAGE) {
      const { data, error } = await this.ctx.db.from("external_items").select("*").eq("resource_id", resourceId).order("id").range(at, at + PAGE - 1);
      if (error) throw new Error("items could not be read");
      out.push(...((data ?? []) as ExternalItemRow[]));
      if ((data ?? []).length < PAGE) return out;
    }
  }

  private async resource(c: ConnectionRow, r: ConnectionResourceRow): Promise<boolean> {
    const db = this.ctx.db;
    const items = await this.items(r.id);
    const byId = new Map(items.map((i) => [i.external_id, i]));
    const goals = [...this.out.memories.values()].map((m) => ({ id: m.memoryId, kind: m.kind, title: m.title }));
    const res: Resource = { externalId: r.external_id, name: r.name, url: r.url, cursor: obj(r.cursor) as Record<string, string> };
    const read: ReadContext = { now: this.now, known: new Set(byId.keys()), mentions: (t) => namedIn(t, goals).length > 0, previousText: c.provider === "google_drive" ? await this.lastText(items) : null };

    const reading: Reading = await withToken(this.ctx, this.id, c.provider, (token) =>
      c.provider === "github" ? github.read(token, res, read)
        : c.provider === "google_calendar" ? calendar.read(token, res, read)
          : drive.read(token, res, { ...read, idByFingerprint: new Map(items.map((i) => [i.fingerprint, i.external_id])) }));

    if (reading.state === "unchanged") {
      this.counts.unchanged++;
      await db.from("connection_resources").update({ last_synced_at: this.now, last_error: null, gone_at: null }).eq("id", r.id);
      return true;
    }
    if (reading.state === "gone") {
      // Removed or no longer shared at the provider. What the owner approved stays theirs.
      this.counts.gone++;
      await db.from("connection_resources").update({ gone_at: r.gone_at ?? this.now, last_synced_at: this.now, last_error: null }).eq("id", r.id);
      return true;
    }
    this.counts.read++;
    for (const k of ["irrelevant", "sensitive", "suspicious"] as const) this.counts[k] += reading.skipped[k] ?? 0;

    const followed = await this.followed(items);
    let statements = reading.statements;
    let text = reading.text;
    const dropped = reading.gone.filter((id) => byId.has(id));
    if (c.provider === "google_calendar") {
      // A cancelled event that is part of the owner's knowledge is a change to propose, not an erasure.
      const ends = dropped.flatMap((id) => {
        const m = followed.get(id)?.memory;
        return m && !byId.get(id)!.gone_at ? [cancelled(id, m.title, m.content, this.now)] : [];
      });
      statements = [...statements, ...ends];
      text = [text, ...ends.map((e) => e.quote)].join("\n");
    }
    const complete = await this.apply(c, r, reading, text, statements, byId, followed);
    if (!complete) {
      this.counts.waiting++;
      return false; // the cursor stays: the rest is read again next time, and what was handled is recognised
    }
    await this.markGone(dropped, byId, followed); // only now: an item marked gone earlier would never be looked at again
    const saved = await db.from("connection_resources")
      .update({ name: reading.name ?? r.name, url: reading.url ?? r.url, cursor: reading.cursor as Json, last_synced_at: this.now, last_error: null, gone_at: null }).eq("id", r.id);
    if (saved.error) throw new Error("cursor could not be saved");
    return true;
  }

  /** The stored text of the last reading, rebuilt from its excerpts (they overlap; offsets are exact). */
  private async lastText(items: ExternalItemRow[]): Promise<string | null> {
    const id = [...items].filter((i) => i.source_id).sort((a, b) => b.changed_at.localeCompare(a.changed_at))[0]?.source_id;
    if (!id) return null;
    const { data } = await this.ctx.db.from("source_chunks").select("content, char_start, char_end").eq("source_id", id).order("idx").limit(PAGE);
    let out = "";
    let end = 0;
    for (const c of data ?? []) {
      if (c.char_end <= end) continue;
      out += "\n".repeat(Math.max(0, c.char_start - end)) + c.content.slice(Math.max(0, end - c.char_start));
      end = c.char_end;
    }
    return out || null;
  }

  private async followed(items: ExternalItemRow[]): Promise<Map<string, Followed>> {
    const ids = items.map((i) => i.proposal_id).filter((x): x is string => x !== null);
    const proposals = new Map<string, { status: string; memoryId: string | null }>();
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await this.ctx.db.from("proposals").select("id, status, applied, payload").in("id", ids.slice(i, i + 100));
      if (error) throw new Error("proposals could not be read");
      for (const p of data ?? []) proposals.set(p.id, { status: p.status, memoryId: str(obj(p.applied).memory_id) ?? str(obj(p.payload).memory_id) });
    }
    return new Map(items.map((i) => {
      const p = i.proposal_id ? proposals.get(i.proposal_id) : undefined;
      const memoryId = i.memory_id ?? (p?.status === "approved" ? p.memoryId : null);
      const memory = memoryId ? this.out.memories.get(this.out.survivor(memoryId)) ?? null : null;
      return [i.external_id, {
        fingerprint: i.fingerprint, memory,
        pendingProposalId: p?.status === "pending" ? i.proposal_id : null,
        // A refused change leaves the memory as it was; only a refused first proposal silences the item.
        rejected: p?.status === "rejected" && !memoryId,
        removed: p?.status === "approved" && !memory,
      }];
    }));
  }

  /** Stores the original and proposes what follows from it. False when the run's share of proposals was used up. */
  private async apply(c: ConnectionRow, r: ConnectionResourceRow, reading: Extract<Reading, { state: "read" }>, text: string, statements: Statement[], byId: Map<string, ExternalItemRow>, followed: Map<string, Followed>): Promise<boolean> {
    const all = [...this.out.memories.values()];
    const work = statements.map((s) => {
      const fp = fingerprint(s);
      return { s, fp, d: decide(s, fp, followed.get(s.externalId) ?? null, all, this.now) };
    }).filter(({ s, fp, d }) => d.do !== "nothing" || byId.get(s.externalId)?.fingerprint !== fp);
    const isDocument = c.provider === "google_drive";
    if (!work.some((w) => w.d.do !== "nothing") && !isDocument) {
      for (const w of work) await this.settle(r.id, w.s, w.fp, w.d, byId, {});
      return true;
    }
    const src = await intakeConnected(this.ctx, text, reading.sourceTitle, { provider: c.provider, connectionId: c.id, url: reading.url ?? null, aiAccess: this.aiAccess });
    if (!src.ok) throw new Error("the original could not be stored");
    const { data: chunks, error: unread } = await this.ctx.db.from("source_chunks").select("id, content").eq("source_id", src.sourceId).order("idx").limit(PAGE);
    if (unread) throw new Error("the original could not be read back"); // without it every quote would look missing

    let complete = true;
    const proposalOf = new Map<string, string>(); // external id → memory proposal of this run
    for (const w of work) {
      if (w.d.do === "nothing") {
        await this.settle(r.id, w.s, w.fp, w.d, byId, { sourceId: src.sourceId });
        continue;
      }
      if (w.d.do === "recognise") {
        this.counts.known++;
        await this.remember(r.id, w.s, w.fp, byId, { sourceId: src.sourceId, memoryId: w.d.memory.memoryId });
        continue;
      }
      if (this.out.made >= SYNC.proposalsPerRun) {
        complete = false;
        break;
      }
      const quote = locate(chunks ?? [], w.s.quote);
      if (!quote) {
        this.counts.failed++; // nothing is proposed without its evidence
        this.lastError = "no_evidence";
        complete = false; // read again next time, never skipped for good
        continue;
      }
      const proposalId = await this.out.propose(w.s, w.d, src.sourceId, quote);
      // The memory behind an item is pinned with its first change, so refusing the change does not silence the item.
      await this.remember(r.id, w.s, w.fp, byId, { sourceId: src.sourceId, proposalId, memoryId: w.d.do === "change" ? w.d.memory.memoryId : undefined });
      if (w.d.replaces) await this.out.withdraw(w.d.replaces);
      if (w.d.do === "propose") {
        proposalOf.set(w.s.externalId, proposalId);
        this.counts.new++;
      } else this.counts[w.d.type === "correct" ? "corrected" : "changed"]++;
    }
    await this.links(work.filter((w) => w.d.do === "propose").map((w) => w.s), proposalOf, followed, src.sourceId, chunks ?? []);
    return complete;
  }

  /** Links from new items: to what they belong to, and to the goals and projects they name. */
  private async links(fresh: Statement[], proposalOf: Map<string, string>, followed: Map<string, Followed>, sourceId: string, chunks: Chunk[]) {
    for (const s of fresh) {
      const from = proposalOf.get(s.externalId);
      if (!from) continue;
      const quote = locate(chunks, s.quote);
      const partOf = (to: { memoryId?: string; proposalId?: string }) => this.out.link(from, to, "part_of", "من المستودع نفسه.", sourceId, quote);
      const parent = s.partOf ? followed.get(s.partOf)?.memory : null;
      const parentProposal = s.partOf ? proposalOf.get(s.partOf) ?? followed.get(s.partOf)?.pendingProposalId : null;
      if (parent) await partOf({ memoryId: parent.memoryId });
      else if (parentProposal && proposalOf.has(s.partOf!)) await partOf({ proposalId: parentProposal });
await this.out.nameLinks(s, from, sourceId, quote, parent?.memoryId);
    }
  }

  private async markGone(ids: string[], byId: Map<string, ExternalItemRow>, followed: Map<string, Followed>) {
    for (const id of ids) {
      const item = byId.get(id)!;
      if (item.gone_at) continue;
      this.counts.gone++;
      const f = followed.get(id);
      if (f?.pendingProposalId && !f.memory) await this.out.withdraw(f.pendingProposalId); // it no longer exists: nothing left to approve
      // Withdrawn by us, not refused by the owner: the item forgets it, so that it can be proposed if it comes back.
      const forget = f?.pendingProposalId && !f.memory ? { proposal_id: null } : {};
      await this.ctx.db.from("external_items").update({ gone_at: this.now, ...forget }).eq("id", item.id);
    }
  }

  /** Nothing to propose. A waiting change that the source took back is withdrawn with it. */
  private async settle(resourceId: string, s: Statement, fp: string, d: Decision, byId: Map<string, ExternalItemRow>, to: { sourceId?: string }) {
    if (d.do === "nothing" && d.replaces) await this.out.withdraw(d.replaces);
    await this.remember(resourceId, s, fp, byId, to);
  }

  private async remember(resourceId: string, s: Statement, fp: string, byId: Map<string, ExternalItemRow>, to: { sourceId?: string; proposalId?: string; memoryId?: string }) {
    const row = byId.get(s.externalId);
    const links = { ...(to.sourceId ? { source_id: to.sourceId } : {}), ...(to.proposalId ? { proposal_id: to.proposalId } : {}), ...(to.memoryId ? { memory_id: to.memoryId } : {}) };
    const { error } = row
      ? await this.ctx.db.from("external_items").update({ fingerprint: fp, changed_at: this.now, gone_at: null, ...links }).eq("id", row.id)
      : await this.ctx.db.from("external_items").insert({ user_id: this.ctx.user.id, connection_id: this.id, resource_id: resourceId, external_id: s.externalId, fingerprint: fp, ...links });
    if (error) throw new Error("item could not be saved");
  }
}
