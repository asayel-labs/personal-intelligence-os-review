import "server-only";
import type { Ctx } from "@/lib/memory/service";
import { embed, embeddingsConfigured, toVectorLiteral } from "@/lib/ai/embeddings";
import type { Json } from "@/lib/supabase/types";
import { finalize } from "./runner";
import { loadSession } from "./service";

export type DecisionResult =
  | { status: "approved"; memoryId: string }
  | { status: "rejected" }
  | { status: "not_found" }
  | { status: "not_pending" }
  | { status: "error" };

/**
 * Step 6: only this user action turns the chair's synthesis into knowledge.
 * approve_proposal applies the (optionally edited) payload → a `decision` memory whose first
 * version carries proposal_id and the proposal's evidence; then the session records the memory.
 * Both calls are idempotent, so an interrupted approval heals on retry (or via finalize).
 */
export async function approveDecision(ctx: Ctx, sessionId: string, edit: { title: string; content: string }): Promise<DecisionResult> {
  const loaded = await loadSession(ctx, sessionId);
  if (!loaded) return { status: "not_found" };
  const { session, proposal } = loaded;
  if (!proposal || proposal.redacted_at) return { status: "not_found" };
  if (session.status === "decided") return proposal.status === "approved" ? { status: "approved", memoryId: session.decision_memory_id ?? "" } : { status: "not_pending" };
  if (proposal.status === "rejected") return { status: "not_pending" };

  if (proposal.status === "pending") {
    const payload = proposal.payload as Record<string, Json>;
    const edited = edit.title !== payload.title || edit.content !== payload.content;
    const { error } = await ctx.db.rpc("approve_proposal", {
      p_proposal_id: proposal.id,
      p_edited_payload: edited ? { ...payload, title: edit.title, content: edit.content } : undefined,
    });
    if (error) return { status: "error" };
  }
  await finalize(ctx, sessionId);
  const after = await loadSession(ctx, sessionId);
  const memoryId = after?.session.decision_memory_id;
  if (!memoryId) return { status: "error" };
  await embedDecision(ctx, memoryId);
  return { status: "approved", memoryId };
}

export async function rejectDecision(ctx: Ctx, sessionId: string): Promise<DecisionResult> {
  const loaded = await loadSession(ctx, sessionId);
  if (!loaded) return { status: "not_found" };
  const { session, proposal } = loaded;
  if (!proposal) return { status: "not_found" };
  if (session.status === "decided" || proposal.status === "approved") return { status: "not_pending" };
  if (proposal.status === "pending") {
    const { error } = await ctx.db.rpc("reject_proposal", { p_proposal_id: proposal.id });
    if (error) return { status: "error" };
  }
  await finalize(ctx, sessionId);
  return { status: "rejected" };
}

/** Best effort: makes the new decision reachable by semantic search; lexical search works without it. */
async function embedDecision(ctx: Ctx, memoryId: string) {
  if (!embeddingsConfigured(ctx.user.id)) return;
  try {
    const { data } = await ctx.db.from("memory_versions").select("id, title, content, embedding").eq("memory_id", memoryId).is("sys_to", null).maybeSingle();
    if (!data || data.embedding || !data.content) return;
    const [v] = await embed(ctx.db, ctx.user.id, [`${data.title ?? ""}\n${data.content}`]);
    await ctx.db.from("memory_versions").update({ embedding: toVectorLiteral(v) }).eq("id", data.id);
  } catch {
    // lexical search still finds it
  }
}
