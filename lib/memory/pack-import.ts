import "server-only";
import type { Json } from "@/lib/supabase/types";
import { intakeText } from "@/lib/ingest/service";
import {
  findQuote,
  readMarker,
  renderPack,
  statesOf,
  type Pack,
  type PackItem,
} from "@/lib/import/knowledge-pack";
import { createLink, createMemory, flagConflict, recordChange, type Ctx } from "./service";

/**
 * Applies a parsed knowledge pack as the owner's own action. No model is called.
 *
 * 1. The pack's deterministic rendering is stored as a text source (dedup by content hash).
 * 2. Approved items: create + one version per later state (history oldest first), each with
 *    source_id and a change_reason holding the approval date, basis and a resumable marker.
 * 3. Evidence: a verbatim quote of each stored state from the source chunks.
 * 4. Relations between approved items: links (classification "inferred" for approved inferences).
 * 5. Tensions between items that both exist: open conflicts for review (never resolutions).
 * 6. Items marked for review (and links touching them): proposals in one review batch.
 *
 * Idempotent and resumable: importing the same pack again finds its source by hash, reads the
 * markers of states already stored and continues from there; existing links, conflicts, evidence
 * and the review batch are not duplicated. A time budget stops long runs cleanly ("partial").
 */

export type PackApplyResult =
  | {
      ok: true;
      sourceId: string;
      batchId: string | null;
      created: number;
      versions: number;
      alreadyThere: number;
      links: number;
      /** Tensions newly opened by this import. */
      conflicts: number;
      /** Tensions already recorded by an earlier import (any status): not reopened, not counted as new. */
      conflictsExisting: number;
      proposals: number;
      evidence: number;
      failed: number;
      partial: boolean;
    }
  | { ok: false; error: "too_long" | "db" | "failed" };

const BUDGET_MS = 90_000;
const prefixed = (inferred: boolean, reason: string) => (inferred ? `Approved inference (not a cause): ${reason}` : reason).slice(0, 1000);

type Done = { memoryId: string; maxN: number; currentVersion: string | null; versionIds: string[] };

/** States of this pack already stored, keyed by item ref (from the change_reason markers). */
async function storedStates(ctx: Ctx, sourceId: string): Promise<Map<string, Done> | null> {
  const { data, error } = await ctx.db
    .from("memory_versions")
    .select("id, memory_id, change_reason, sys_to")
    .eq("source_id", sourceId)
    .in("change_type", ["create", "update", "correct"]);
  if (error) return null;
  const done = new Map<string, Done>();
  for (const v of data ?? []) {
    const m = readMarker(v.change_reason);
    if (!m) continue;
    const d = done.get(m.ref) ?? { memoryId: v.memory_id, maxN: 0, currentVersion: null, versionIds: [] };
    d.versionIds.push(v.id);
    if (m.n > d.maxN) d.maxN = m.n;
    if (m.n === m.total && v.sys_to === null) d.currentVersion = v.id;
    done.set(m.ref, d);
  }
  return done;
}

export async function applyPack(ctx: Ctx, pack: Pack): Promise<PackApplyResult> {
  const started = Date.now();
  const late = () => Date.now() - started > BUDGET_MS;

  const src = await intakeText(ctx, renderPack(pack), `Knowledge pack · ${pack.title}`);
  if (!src.ok) return { ok: false, error: src.error === "too_long" ? "too_long" : "db" };
  const sourceId = src.sourceId;

  const { data: chunkRows, error: chunkErr } = await ctx.db
    .from("source_chunks")
    .select("id, content")
    .eq("source_id", sourceId)
    .order("idx");
  if (chunkErr) return { ok: false, error: "db" };
  const chunks = chunkRows ?? [];

  const done = await storedStates(ctx, sourceId);
  if (!done) return { ok: false, error: "db" };

  const r = { created: 0, versions: 0, alreadyThere: 0, links: 0, conflicts: 0, conflictsExisting: 0, proposals: 0, evidence: 0, failed: 0, partial: false };
  const quoteFor = new Map<string, string>(); // version id → content to quote

  // ── 2. Approved items, with their history ──
  for (const it of pack.items.filter((i) => i.direct)) {
    if (late()) {
      r.partial = true;
      break;
    }
    const states = statesOf(pack, it);
    const d = done.get(it.ref);
    if (d && d.maxN >= states.length) {
      r.alreadyThere++;
      continue;
    }
    try {
      let memoryId = d?.memoryId ?? null;
      for (const s of states.slice(d?.maxN ?? 0)) {
        let versionId: string;
        if (!memoryId) {
          const row = await createMemory(ctx, {
            kind: it.kind, title: s.title, content: s.content, epistemic: s.epistemic,
            reason: s.reason, validFrom: s.validFrom, validTo: s.validTo, sourceId, skipEmbedding: true,
          });
          memoryId = row.memory_id;
          versionId = row.version_id;
          r.created++;
        } else {
          versionId = await recordChange(ctx, {
            memoryId, changeType: s.change === "correct" ? "correct" : "update",
            title: s.title, content: s.content, reason: s.reason,
            validFrom: s.validFrom, validTo: s.validTo, epistemic: s.epistemic, sourceId, skipEmbedding: true,
          });
        }
        r.versions++;
        quoteFor.set(versionId, s.content);
        const cur = done.get(it.ref) ?? { memoryId, maxN: 0, currentVersion: null, versionIds: [] };
        cur.maxN = s.n;
        cur.versionIds.push(versionId);
        if (s.n === s.total) cur.currentVersion = versionId;
        done.set(it.ref, cur);
      }
    } catch {
      r.failed++;
    }
  }

  // ── 3. Evidence for stored states that have none yet ──
  const allVersions = [...done.values()].flatMap((d) => d.versionIds);
  if (allVersions.length) {
    const { data: ev } = await ctx.db.from("evidence").select("subject_version_id").in("subject_version_id", allVersions).is("sys_to", null);
    const has = new Set((ev ?? []).map((e) => e.subject_version_id));
    // States stored by an earlier, interrupted run: recover their content from the pack.
    for (const it of pack.items) {
      const d = done.get(it.ref);
      if (!d) continue;
      const states = statesOf(pack, it);
      if (d.currentVersion && !quoteFor.has(d.currentVersion)) quoteFor.set(d.currentVersion, states[states.length - 1].content);
    }
    const rows: { user_id: string; subject_version_id: string; cited_chunk_id: string; quote: string; stance: "supports" }[] = [];
    for (const [versionId, content] of quoteFor) {
      if (has.has(versionId)) continue;
      const q = findQuote(chunks, content);
      if (q) rows.push({ user_id: ctx.user.id, subject_version_id: versionId, cited_chunk_id: q.chunkId, quote: q.quote, stance: "supports" });
    }
    if (rows.length) {
      const { error } = await ctx.db.from("evidence").insert(rows);
      if (error) r.failed += rows.length;
      else r.evidence += rows.length;
    }
  }

  // ── 4. Links between items that exist ──
  const memOf = (ref: string) => done.get(ref)?.memoryId ?? null;
  const ids = [...new Set([...done.values()].map((d) => d.memoryId))];
  const existing = new Set<string>();
  if (ids.length) {
    const { data: lk } = await ctx.db
      .from("memory_links")
      .select("from_memory_id, to_memory_id, relation_type")
      .in("from_memory_id", ids)
      .is("sys_to", null);
    for (const l of lk ?? []) existing.add(`${l.from_memory_id}|${l.to_memory_id}|${l.relation_type}`);
  }
  for (const l of pack.links.filter((x) => x.mode === "direct")) {
    if (late()) {
      r.partial = true;
      break;
    }
    const from = memOf(l.from);
    const to = memOf(l.to);
    if (!from || !to || existing.has(`${from}|${to}|${l.relation}`)) continue;
    try {
      await createLink(ctx, { from, to, relation: l.relation, reason: prefixed(l.inferred, l.reason), validFrom: l.valid_from }, l.inferred ? "inferred" : "user");
      existing.add(`${from}|${to}|${l.relation}`);
      r.links++;
    } catch {
      r.failed++;
    }
  }

  // ── 5. Tensions: open conflicts once both items exist. A pair already recorded (any status, any
  // order) is counted as existing and left alone, so a re-import never reports old tensions as new.
  const pairKey = (x: string, y: string) => (x < y ? `${x}|${y}` : `${y}|${x}`);
  const tensionVersions = [...new Set(pack.tensions.flatMap((t) => [done.get(t.a)?.currentVersion, done.get(t.b)?.currentVersion]).filter((v): v is string => Boolean(v)))];
  const knownConflicts = new Set<string>();
  if (tensionVersions.length) {
    const { data: known, error: knownErr } = await ctx.db
      .from("conflicts")
      .select("version_a, version_b")
      .in("version_a", tensionVersions)
      .in("version_b", tensionVersions);
    if (knownErr) return { ok: false, error: "db" };
    for (const k of known ?? []) knownConflicts.add(pairKey(k.version_a, k.version_b));
  }
  for (const t of pack.tensions) {
    const a = done.get(t.a)?.currentVersion;
    const b = done.get(t.b)?.currentVersion;
    if (!a || !b) continue;
    if (knownConflicts.has(pairKey(a, b))) {
      r.conflictsExisting++;
      continue;
    }
    try {
      await flagConflict(
        ctx,
        {
          versionA: a, versionB: b, relation: "contradicts", kind: t.kind,
          explanation: `${t.inferred ? "Knowledge pack — approved inference, not a confirmed contradiction: " : "Knowledge pack: "}${t.explanation}`.slice(0, 2000),
        },
        "user",
      );
      r.conflicts++;
      knownConflicts.add(pairKey(a, b));
    } catch {
      r.failed++;
    }
  }

  // ── 6. Items for review → one batch of proposals (created once per pack source) ──
  const review = pack.items.filter((i) => !i.direct && !done.has(i.ref));
  let batchId: string | null = null;
  const { data: prior } = await ctx.db.from("review_batches").select("id").eq("source_id", sourceId).eq("origin", "inbox").limit(1);
  if (prior?.[0]) batchId = prior[0].id;
  else if (review.length && !r.partial) {
    const out = await proposeForReview(ctx, pack, review, sourceId, chunks, memOf);
    if (!out) r.failed++;
    else {
      batchId = out.batchId;
      r.proposals = out.proposals;
    }
  }
  return { ok: true, sourceId, batchId, ...r };
}

async function proposeForReview(
  ctx: Ctx,
  pack: Pack,
  review: PackItem[],
  sourceId: string,
  chunks: { id: string; content: string }[],
  memOf: (ref: string) => string | null,
): Promise<{ batchId: string; proposals: number } | null> {
  const { data: batch, error } = await ctx.db
    .from("review_batches")
    .insert({ user_id: ctx.user.id, origin: "inbox", source_id: sourceId, title: `Knowledge pack · ${pack.title}`.slice(0, 300) })
    .select("id")
    .single();
  if (error || !batch) return null;
  const fail = async () => {
    await ctx.db.rpc("reject_batch", { p_batch_id: batch.id });
    await ctx.db.from("review_batches").delete().eq("id", batch.id);
    return null;
  };
  const proposalOf = new Map<string, string>();
  const evidence: { user_id: string; subject_proposal_id: string; cited_chunk_id: string; quote: string; stance: "supports" }[] = [];
  let n = 0;
  for (const it of review) {
    // Proposals carry the current state; earlier states stay in the source text (quoted there).
    const s = statesOf(pack, it).at(-1)!;
    const { data, error: e } = await ctx.db
      .from("proposals")
      .insert({
        user_id: ctx.user.id, batch_id: batch.id, type: "memory", origin: "inbox", source_id: sourceId,
        payload: {
          kind: it.kind, title: s.title, content: s.content, valid_from: s.validFrom, valid_to: s.validTo ?? null,
          epistemic_status: s.epistemic, reason: s.reason, source_id: sourceId,
        } as unknown as Json,
        rationale: `From your knowledge pack, marked for review${it.note ? `: ${it.note}` : "."}`.slice(0, 2000),
      })
      .select("id")
      .single();
    if (e || !data) return fail();
    proposalOf.set(it.ref, data.id);
    n++;
    const q = findQuote(chunks, s.content);
    if (q) evidence.push({ user_id: ctx.user.id, subject_proposal_id: data.id, cited_chunk_id: q.chunkId, quote: q.quote, stance: "supports" });
  }
  for (const l of pack.links.filter((x) => x.mode === "proposal")) {
    const side = (ref: string) => {
      const m = memOf(ref);
      if (m) return { memory: m, proposal: null };
      const p = proposalOf.get(ref);
      return p ? { memory: null, proposal: p } : null;
    };
    const from = side(l.from);
    const to = side(l.to);
    if (!from || !to) continue;
    const { error: e } = await ctx.db.from("proposals").insert({
      user_id: ctx.user.id, batch_id: batch.id, type: "link", origin: "inbox", source_id: sourceId,
      payload: {
        from_memory_id: from.memory, to_memory_id: to.memory, from_proposal_id: from.proposal, to_proposal_id: to.proposal,
        relation_type: l.relation, reason: prefixed(l.inferred, l.reason), classification: l.inferred ? "inferred" : "user",
        valid_from: l.valid_from ?? null, valid_to: null,
      } as unknown as Json,
      rationale: prefixed(l.inferred, l.reason),
    });
    if (e) return fail();
    n++;
  }
  if (evidence.length) {
    const { error: e } = await ctx.db.from("evidence").insert(evidence);
    if (e) return fail();
  }
  return { batchId: batch.id, proposals: n };
}
