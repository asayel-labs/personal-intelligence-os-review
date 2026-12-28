// Database types for supabase-js. Derived from the types generated from the remote project
// (Supabase MCP `generate_typescript_types`, 2026-12-01) and kept in sync with
// supabase/migrations. Insert/Update are relaxed to Partial<Row>: the database itself enforces
// required columns, defaults and guard triggers.
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Table<Row> = { Row: Row; Insert: Partial<Row>; Update: Partial<Row>; Relationships: [] };

export type MemoryKind = "person" | "project" | "skill" | "goal" | "decision" | "idea" | "document" | "fact" | "belief" | "plan" | "memory" | "interest" | "preference" | "lesson";
export type EpistemicStatus = "fact" | "belief" | "plan" | "decision" | "assumption" | "question" | "inference";
export type ChangeType = "create" | "update" | "correct" | "retract" | "merge" | "carry";
export type RelationType =
  | "relates_to" | "supports" | "contradicts" | "depends_on" | "part_of" | "involves" | "requires_skill"
  | "advances_goal" | "decided_by" | "derived_from" | "inspired_by" | "supersedes" | "merged_into";
export type LinkClassification = "user" | "extracted" | "inferred";
export type KnowledgeOrigin = "user" | "onboarding" | "inbox" | "dream" | "serendipity" | "council" | "assistant" | "blind_spot" | "connector";
export type SourceKind = "note" | "upload" | "chat" | "council" | "connected";
export type ProposalType = "memory" | "version" | "retraction" | "link" | "merge" | "conflict_resolution" | "decision";
export type ProposalStatus = "pending" | "approved" | "rejected";
export type ConflictRelation = "contradicts" | "duplicates" | "refines";
export type ConflictStatus = "open" | "resolved" | "dismissed";
export type SupportCheck = "unchecked" | "supports" | "partial" | "does_not_support";
export type Advisor = "system" | "strategic" | "technical" | "critical" | "creative" | "chair";

export type ProfileRow = { user_id: string; display_name: string | null; locale: string; is_demo: boolean; share_new: boolean; onboarding_state: Json; created_at: string };
export type SourceRow = { id: string; user_id: string; kind: SourceKind; title: string; mime: string | null; storage_path: string | null; sha256: string | null; byte_size: number | null; trust: string; ingested_at: string; provider: string | null; connection_id: string | null; external_url: string | null; ai_access: AiAccess };
export type ChunkRow = { id: string; user_id: string; source_id: string; idx: number; content: string; char_start: number; char_end: number; embedding: string | null; created_at: string };
/** "private" items never reach an AI provider; anything but "allowed" is treated as private. */
export type AiAccess = "allowed" | "private";
/** Only "shared" items are served to outside AI tools. */
export type ExternalAccess = "closed" | "shared";
export type MemoryRow = { id: string; user_id: string; kind: MemoryKind; status: "active" | "merged"; merged_into_id: string | null; ai_access: AiAccess; external_access: ExternalAccess; created_at: string };
export type VersionRow = {
  id: string; user_id: string; memory_id: string; version_no: number; title: string | null; content: string | null; summary: string | null;
  epistemic_status: EpistemicStatus; change_type: ChangeType; change_reason: string | null; supersedes_version_id: string | null; retracted: boolean;
  valid_from: string; valid_to: string | null; sys_from: string; sys_to: string | null; origin: KnowledgeOrigin; proposal_id: string | null;
  source_id: string | null; source_deleted: boolean; embedding: string | null; redacted_at: string | null;
};
export type LinkRow = {
  id: string; user_id: string; from_memory_id: string; to_memory_id: string; relation_type: RelationType; reason: string;
  classification: LinkClassification; origin: KnowledgeOrigin; proposal_id: string | null; valid_from: string; valid_to: string | null; sys_from: string; sys_to: string | null;
};
export type ConversationRow = { id: string; user_id: string; title: string | null; as_of_sys: string | null; as_of_valid: string | null; created_at: string };
export type MessageRow = { id: string; user_id: string; conversation_id: string; role: "user" | "assistant"; content: string | null; claims: Json | null; retrieval: Json | null; created_at: string; redacted_at: string | null };
export type CouncilSessionRow = { id: string; user_id: string; question: string; frame: string | null; evidence_snapshot: Json; status: string; token_budget: number; tokens_used: number; decision_memory_id: string | null; created_at: string; decided_at: string | null; run_lease: string | null; run_lease_until: string | null };
export type CouncilTurnRow = { id: string; user_id: string; session_id: string; step: number; advisor: Advisor; content: Json; tokens_in: number; tokens_out: number; created_at: string };
export type DreamRunRow = { id: string; user_id: string; status: string; stats: Json; tokens_used: number; created_at: string; finished_at: string | null };
export type ReviewBatchRow = { id: string; user_id: string; origin: KnowledgeOrigin; source_id: string | null; title: string | null; created_at: string };
export type ProposalRow = {
  id: string; user_id: string; batch_id: string | null; type: ProposalType; payload: Json; edited_payload: Json | null; rationale: string | null;
  origin: KnowledgeOrigin; source_id: string | null; status: ProposalStatus; applied: Json | null; created_at: string; decided_at: string | null; redacted_at: string | null;
};
export type EvidenceRow = {
  id: string; user_id: string; subject_version_id: string | null; subject_link_id: string | null; subject_message_id: string | null; subject_turn_id: string | null;
  subject_proposal_id: string | null; cited_chunk_id: string | null; cited_version_id: string | null; quote: string | null; stance: "supports" | "contradicts";
  support_check: SupportCheck; sys_from: string; sys_to: string | null;
};
export type ConflictKind = "logical" | "temporal" | "decision" | "goal_tension";
export type ConflictRow = {
  id: string; user_id: string; version_a: string; version_b: string; relation: ConflictRelation; kind: ConflictKind | null; explanation: string | null; detected_by: string;
  status: ConflictStatus; resolution: string | null; created_at: string; resolved_at: string | null;
};
// Evolution (20261221120000_v2_evolution): owner/AI overrides of rule-computed labels and domains; narrative cache.
export type ChangeLabel = "new_knowledge" | "world_change" | "status_change" | "elaboration" | "rewording" | "restatement" | "correction" | "retraction";
export type LifeDomain = "career" | "education" | "skills" | "projects" | "goals" | "interests" | "priorities" | "preferences" | "values" | "working_style" | "people" | "other";
export type VersionLabelRow = { id: string; user_id: string; version_id: string; label: ChangeLabel; method: "ai" | "user"; sys_from: string; sys_to: string | null };
export type MemoryFacetRow = { id: string; user_id: string; memory_id: string; domain: LifeDomain; method: "ai" | "user"; sys_from: string; sys_to: string | null };
export type EvolutionNarrativeRow = {
  id: string; user_id: string; selection_key: string; input_hash: string; locale: "ar" | "en"; claims: Json; cites: Json; model: string | null;
  support_checked: boolean; created_at: string;
};
// Blind spots (20261224090100_v2_blind_spots): what the owner decided about a question; open questions are computed.
export type GapDecisionRow = {
  id: string; user_id: string; fingerprint: string; gap_type: string; memory_id: string | null; version_id: string | null; message_id: string | null; session_id: string | null;
  status: "answered" | "snoozed" | "dismissed" | "not_important" | "premise_rejected"; question: string | null; basis: Json; snooze_until: string | null; snooze_count: number;
  source_id: string | null; batch_id: string | null; decided_at: string;
};
// Connections (20261225120100_v2_connections): external accounts the owner connected. Secrets are not in this schema.
export type ConnectionRow = {
  id: string; user_id: string; provider: "github" | "google_calendar" | "google_drive"; account_id: string; account_label: string; scopes: string[];
  status: "active" | "paused" | "needs_reauth" | "disconnected"; ai_access: AiAccess; retry_at: string | null; last_synced_at: string | null; last_error: string | null;
  created_at: string; connected_at: string;
};
export type ConnectionResourceRow = {
  id: string; user_id: string; connection_id: string; external_id: string; name: string; url: string | null; cursor: Json; last_synced_at: string | null;
  last_error: string | null; gone_at: string | null; created_at: string;
};
export type ExternalItemRow = {
  id: string; user_id: string; connection_id: string; resource_id: string; external_id: string; fingerprint: string; source_id: string | null;
  proposal_id: string | null; memory_id: string | null; first_seen_at: string; changed_at: string; gone_at: string | null;
};
export type SyncRunRow = {
  id: string; user_id: string; connection_id: string; trigger: "manual" | "auto" | "resume"; status: "running" | "done" | "partial" | "failed"; counts: Json;
  error_code: string | null; batch_id: string | null; started_at: string; finished_at: string | null;
};
export type UsageEventRow = { id: number; user_id: string; kind: string; model: string | null; tokens_in: number; tokens_out: number; latency_ms: number | null; created_at: string };
export type AuditRow = { id: number; user_id: string; action: string; target_type: string; target_id: string | null; created_at: string };

export type KnowledgeAtRow = {
  memory_id: string; kind: MemoryKind; version_id: string; version_no: number; title: string; content: string; epistemic_status: EpistemicStatus;
  change_type: ChangeType; change_reason: string | null; valid_from: string; valid_to: string | null; sys_from: string; sys_to: string | null;
  origin: KnowledgeOrigin; source_id: string | null; source_deleted: boolean;
};
export type HistoryRow = {
  version_id: string; version_no: number; title: string | null; content: string | null; epistemic_status: EpistemicStatus; change_type: ChangeType;
  change_reason: string | null; supersedes_version_id: string | null; retracted: boolean; valid_from: string; valid_to: string | null; sys_from: string;
  sys_to: string | null; origin: KnowledgeOrigin; proposal_id: string | null; source_id: string | null; source_deleted: boolean; redacted_at: string | null;
};
export type LinkAtRow = {
  link_id: string; from_memory_id: string; to_memory_id: string; relation_type: RelationType; reason: string; classification: LinkClassification;
  origin: KnowledgeOrigin; valid_from: string; valid_to: string | null;
};
export type NeighborRow = { memory_id: string; depth: number; via_link_id: string; from_memory_id: string; relation_type: RelationType; reason: string };
export type EvidenceForRow = { evidence_id: string; cited_chunk_id: string | null; cited_version_id: string | null; source_id: string | null; quote: string | null; stance: string; support_check: SupportCheck };
export type SearchRow = { item_type: "version" | "chunk"; item_id: string; memory_id: string | null; source_id: string | null; title: string | null; snippet: string | null; score: number };
export type DiffRow = { memory_id: string; change: "added" | "removed" | "changed"; before_version_id: string | null; after_version_id: string | null };

export type McpGrantRow = { id: string; user_id: string; client_id: string; client_name: string; client_host: string; scopes: string[]; created_at: string; expires_at: string; last_used_at: string | null; revoked_at: string | null };
export type McpRequestRow = { id: string; user_id: string; grant_id: string; tool: "search" | "fetch" | "changes" | "propose"; outcome: "ok" | "empty" | "not_found" | "scope" | "limited"; items: string[]; sent: number; kept: number; created_at: string };
/** What a tool sent. The text is emptied once it became a proposal. */
export type McpSubmissionRow = { id: string; user_id: string; grant_id: string; fingerprint: string; kind: MemoryKind | null; title: string | null; content: string | null; basis: "said" | "inferred"; quote: string | null; since: string | null; about: string | null; state: "new" | "working" | "done"; outcome: "proposed" | "change" | "known" | "repeat" | "refused" | null; claimed_at: string | null; created_at: string };
type McpWho = { p_token_hash: string; p_resource: string };
type McpTokens = { ok: boolean; scopes?: string[] };

type Fn<Args, Returns> = { Args: Args; Returns: Returns };
type Opt<T> = T | undefined;

export type Database = {
  __InternalSupabase: { PostgrestVersion: "17.1" };
  public: {
    Tables: {
      profiles: Table<ProfileRow>; sources: Table<SourceRow>; source_chunks: Table<ChunkRow>; memories: Table<MemoryRow>;
      memory_versions: Table<VersionRow>; memory_links: Table<LinkRow>; conversations: Table<ConversationRow>; messages: Table<MessageRow>;
      council_sessions: Table<CouncilSessionRow>; council_turns: Table<CouncilTurnRow>; dream_runs: Table<DreamRunRow>;
      review_batches: Table<ReviewBatchRow>; proposals: Table<ProposalRow>; evidence: Table<EvidenceRow>; conflicts: Table<ConflictRow>;
      usage_events: Table<UsageEventRow>; audit_log: Table<AuditRow>;
      version_labels: Table<VersionLabelRow>; memory_facets: Table<MemoryFacetRow>; evolution_narratives: Table<EvolutionNarrativeRow>;
      gap_decisions: Table<GapDecisionRow>;
      connections: Table<ConnectionRow>; connection_resources: Table<ConnectionResourceRow>; external_items: Table<ExternalItemRow>; sync_runs: Table<SyncRunRow>;
      mcp_grants: Table<McpGrantRow>; mcp_requests: Table<McpRequestRow>; mcp_submissions: Table<McpSubmissionRow>;
    };
    Views: { [_ in never]: never };
    Functions: {
      mcp_consent: Fn<{ p_client_id: string; p_client_name: string; p_client_host: string; p_redirect_uri: string; p_challenge: string; p_resource: string; p_scopes: string[]; p_code_hash: string }, undefined>;
      mcp_exchange: Fn<{ p_code_hash: string; p_client_id: string; p_redirect_uri: string; p_challenge: string; p_resource: string; p_access_hash: string; p_refresh_hash: string }, McpTokens>;
      mcp_refresh: Fn<{ p_refresh_hash: string; p_client_id: string; p_access_hash: string; p_new_refresh_hash: string }, McpTokens>;
      mcp_forget: Fn<{ p_token_hash: string }, undefined>;
      revoke_mcp_grant: Fn<{ p_id: string }, undefined>;
      set_mcp_scopes: Fn<{ p_id: string; p_scopes: string[] }, undefined>;
      mcp_propose: Fn<McpWho & { p_items: Json }, Json>;
      mcp_status: Fn<McpWho, { scopes: string[]; client_id: string } | null>;
      mcp_search: Fn<McpWho & { p_query: string; p_kinds?: MemoryKind[]; p_about_owner?: MemoryKind[]; p_sys?: string; p_valid?: string; p_limit?: number; p_forms?: string[] }, Json>;
      mcp_fetch: Fn<McpWho & { p_id: string; p_sys?: string; p_valid?: string }, Json>;
      mcp_changes: Fn<McpWho & { p_from: string; p_to: string; p_limit?: number }, Json>;
      create_memory: Fn<{ p_kind: MemoryKind; p_title: string; p_content: string; p_valid_from?: string; p_valid_to?: string; p_epistemic?: EpistemicStatus; p_reason?: string; p_source_id?: string; p_origin?: KnowledgeOrigin; p_proposal_id?: string; p_embedding?: string }, { memory_id: string; version_id: string }[]>;
      record_change: Fn<{ p_memory_id: string; p_change_type: ChangeType; p_title: Opt<string>; p_content: Opt<string>; p_valid_from: string; p_valid_to?: string; p_reason?: string; p_source_id?: string; p_epistemic?: EpistemicStatus; p_expected_version?: number; p_origin?: KnowledgeOrigin; p_proposal_id?: string; p_embedding?: string }, string>;
      merge_memories: Fn<{ p_keep: string; p_merge: string; p_reason: string; p_origin?: KnowledgeOrigin; p_proposal_id?: string }, string>;
      create_link: Fn<{ p_from: string; p_to: string; p_relation: RelationType; p_reason: string; p_classification?: LinkClassification; p_valid_from?: string; p_valid_to?: string; p_origin?: KnowledgeOrigin; p_proposal_id?: string }, string>;
      retract_link: Fn<{ p_link_id: string }, undefined>;
      end_link: Fn<{ p_link_id: string; p_valid_to: string }, string>;
      knowledge_at: Fn<{ p_sys?: string; p_valid?: string }, KnowledgeAtRow[]>;
      memory_history: Fn<{ p_memory_id: string }, HistoryRow[]>;
      links_at: Fn<{ p_sys?: string; p_valid?: string }, LinkAtRow[]>;
      graph_neighbors: Fn<{ p_seeds: string[]; p_depth?: number; p_sys?: string; p_valid?: string; p_limit?: number }, NeighborRow[]>;
      evidence_for: Fn<{ p_version_id?: string; p_link_id?: string; p_sys?: string }, EvidenceForRow[]>;
      search_knowledge: Fn<{ p_query: string; p_embedding?: string; p_sys?: string; p_valid?: string; p_limit?: number }, SearchRow[]>;
      compare_versions: Fn<{ p_before: string; p_after: string }, Json>;
      diff_snapshots: Fn<{ p_sys_a: string; p_valid_a: string; p_sys_b?: string; p_valid_b?: string }, DiffRow[]>;
      flag_conflict: Fn<{ p_version_a: string; p_version_b: string; p_relation: ConflictRelation; p_explanation: string; p_detected_by?: string; p_kind?: ConflictKind }, string>;
      resolve_conflict: Fn<{ p_conflict_id: string; p_status: ConflictStatus; p_resolution?: string }, undefined>;
      approve_proposal: Fn<{ p_proposal_id: string; p_edited_payload?: Json }, Json>;
      reject_proposal: Fn<{ p_proposal_id: string }, undefined>;
      approve_batch: Fn<{ p_batch_id: string; p_only?: string[] }, { proposal_id: string; applied: Json }[]>;
      reject_batch: Fn<{ p_batch_id: string; p_only?: string[] }, number>;
      delete_memory: Fn<{ p_memory_id: string }, boolean>;
      source_dependents: Fn<{ p_source_id: string }, { memory_id: string; version_id: string; via: string }[]>;
      delete_source: Fn<{ p_source_id: string }, string>;
      redact_version: Fn<{ p_version_id: string }, undefined>;
      /** Demo account only (profiles.is_demo): wipes the caller's data and reseeds the synthetic fixture. */
      reset_demo: Fn<Record<string, never>, { seeded: Record<string, number>; storage_paths_to_remove: string[] }>;
      claim_council_run: Fn<{ p_session_id: string; p_seconds?: number }, string | null>;
      usage_tokens_since: Fn<{ p_since: string }, number>;
      /** Caller's own session only (RLS); redacts the decision proposal it produced. */
      delete_council_session: Fn<{ p_session_id: string }, undefined>;
      /** Deletes the caller's account and every row they own; refuses the demo account. */
      delete_account: Fn<Record<string, never>, { storage_paths_to_remove: string[] }>;
      set_change_label: Fn<{ p_version_id: string; p_label: ChangeLabel; p_method?: "ai" | "user" }, string | null>;
      save_connection: Fn<{ p_id: string; p_provider: string; p_account_id: string; p_account_label: string; p_scopes: string[]; p_ciphertext: string; p_key_version: string }, string>;
      connection_secret: Fn<{ p_id: string }, { ciphertext: string; key_version: string; version: number }[]>;
      claim_secret_refresh: Fn<{ p_id: string; p_version: number }, boolean>;
      swap_connection_secret: Fn<{ p_id: string; p_version: number; p_ciphertext: string; p_key_version: string }, boolean>;
      disconnect_connection: Fn<{ p_id: string }, undefined>;
      forget_connection_links: Fn<{ p_id: string }, number>;
      claim_sync: Fn<{ p_connection_id: string; p_trigger: string }, string>;
      finish_sync: Fn<{ p_run_id: string; p_status: string; p_counts: Json; p_error?: string; p_batch_id?: string; p_retry_at?: string }, undefined>;
      set_memory_domain: Fn<{ p_memory_id: string; p_domain: LifeDomain }, string>;
    };
    Enums: {
      memory_kind: MemoryKind; epistemic_status: EpistemicStatus; change_type: ChangeType; relation_type: RelationType;
      link_classification: LinkClassification; knowledge_origin: KnowledgeOrigin; source_kind: SourceKind; proposal_type: ProposalType;
      proposal_status: ProposalStatus; conflict_relation: ConflictRelation; conflict_status: ConflictStatus; support_check: SupportCheck;
      advisor: Advisor; memory_status: "active" | "merged"; change_label: ChangeLabel; life_domain: LifeDomain;
    };
    CompositeTypes: { [_ in never]: never };
  };
};
