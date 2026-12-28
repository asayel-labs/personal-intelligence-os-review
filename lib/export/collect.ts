import "server-only";
import type { ServerClient } from "@/lib/supabase/server";

const PAGE = 1000;
const MAX_ROWS = 50_000;

/** Reads every row of a table the user owns (RLS), paginated and capped. */
async function all<T>(db: ServerClient, table: string, columns: string, order = "id"): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    // Table name is one of the fixed literals below, never user input.
    const { data, error } = await (db.from(table as "memories") as unknown as ReturnType<ServerClient["from"]>)
      .select(columns)
      .order(order, { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`export failed on ${table}`);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

/** Everything the user owns, without embeddings (derived, large) and without secrets. */
export async function collectExport(db: ServerClient) {
  const [profile, memories, versions, links, sources, chunks, evidence, conflicts, batches, proposals, conversations, messages, councils, turns, gapDecisions, connections, connectionResources, externalItems, syncRuns, externalApps, externalReads, externalSent] = await Promise.all([
    all(db, "profiles", "user_id, display_name, locale, is_demo, share_new, onboarding_state, created_at", "user_id"),
    all(db, "memories", "id, kind, status, merged_into_id, ai_access, external_access, created_at"),
    all(db, "memory_versions", "id, memory_id, version_no, title, content, summary, epistemic_status, change_type, change_reason, supersedes_version_id, retracted, valid_from, valid_to, sys_from, sys_to, origin, proposal_id, source_id, source_deleted, redacted_at"),
    all(db, "memory_links", "id, from_memory_id, to_memory_id, relation_type, reason, classification, origin, proposal_id, valid_from, valid_to, sys_from, sys_to"),
    all(db, "sources", "id, kind, title, mime, storage_path, sha256, byte_size, ingested_at, provider, connection_id, external_url, ai_access"),
    all(db, "source_chunks", "id, source_id, idx, content, char_start, char_end, created_at"),
    all(db, "evidence", "id, subject_version_id, subject_link_id, subject_message_id, subject_turn_id, subject_proposal_id, cited_chunk_id, cited_version_id, quote, stance, support_check, sys_from, sys_to"),
    all(db, "conflicts", "id, version_a, version_b, relation, explanation, detected_by, status, resolution, created_at, resolved_at"),
    all(db, "review_batches", "id, origin, source_id, title, created_at"),
    all(db, "proposals", "id, batch_id, type, payload, edited_payload, rationale, origin, source_id, status, applied, created_at, decided_at, redacted_at"),
    all(db, "conversations", "id, title, as_of_sys, as_of_valid, created_at"),
    all(db, "messages", "id, conversation_id, role, content, claims, retrieval, created_at, redacted_at"),
    all(db, "council_sessions", "id, question, frame, evidence_snapshot, status, token_budget, tokens_used, decision_memory_id, created_at, decided_at"),
    all(db, "council_turns", "id, session_id, step, advisor, content, tokens_in, tokens_out, created_at"),
    all(db, "gap_decisions", "id, fingerprint, gap_type, memory_id, message_id, session_id, status, question, basis, snooze_until, source_id, batch_id, decided_at"),
    // What was connected and followed. Access keys are never exported.
    all(db, "connections", "id, provider, account_label, scopes, status, ai_access, last_synced_at, created_at"),
    all(db, "connection_resources", "id, connection_id, external_id, name, url, last_synced_at, gone_at, created_at"),
    all(db, "external_items", "id, connection_id, resource_id, external_id, source_id, proposal_id, memory_id, first_seen_at, changed_at, gone_at"),
    all(db, "sync_runs", "id, connection_id, trigger, status, counts, error_code, batch_id, started_at, finished_at"),
    // Which outside apps were allowed to read, and what they read.
    all(db, "mcp_grants", "id, client_id, client_name, client_host, scopes, created_at, expires_at, last_used_at, revoked_at"),
    all(db, "mcp_requests", "id, grant_id, tool, outcome, items, sent, kept, created_at"),
    all(db, "mcp_submissions", "id, grant_id, kind, title, content, basis, quote, since, state, outcome, created_at"),
  ]);
  return { profile: profile[0] ?? null, memories, versions, links, sources, chunks, evidence, conflicts, batches, proposals, conversations, messages, councils, turns, gapDecisions, connections, connectionResources, externalItems, syncRuns, externalApps, externalReads, externalSent };
}
