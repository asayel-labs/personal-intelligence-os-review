-- 0700 · Row Level Security, least-privilege grants, storage policies.
-- Supabase grants ALL on public objects to anon/authenticated by default. We revoke everything,
-- then grant back exactly what each role needs. anon gets nothing at all.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- ── RLS: every user-owned table, owner-only ─────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','sources','source_chunks','memories','memory_versions','memory_links','evidence','conflicts',
    'review_batches','proposals','council_sessions','council_turns','dream_runs','conversations','messages',
    'usage_events','audit_log'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy owner_select on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check (user_id = (select auth.uid()))', t);
    execute format('create policy owner_update on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using (user_id = (select auth.uid()))', t);
  end loop;
end $$;
-- RLS is not FORCEd: the table owner (the migration role, which also owns the few audited
-- SECURITY DEFINER functions) is exempt; every client role — anon, authenticated — is bound.

-- ── Table grants (column-level where writes are narrow) ─────────────────────
grant select on all tables in schema public to authenticated;

grant update (display_name, locale, onboarding_state) on public.profiles to authenticated;

grant insert (user_id, kind, title, mime, storage_path, sha256, byte_size) on public.sources to authenticated;
grant update (storage_path) on public.sources to authenticated;
grant delete on public.sources to authenticated;

grant insert (user_id, source_id, idx, content, char_start, char_end, embedding) on public.source_chunks to authenticated;
grant update (embedding) on public.source_chunks to authenticated;

grant insert (user_id, kind) on public.memories to authenticated;
grant update (status, merged_into_id) on public.memories to authenticated;
grant delete on public.memories to authenticated;

grant insert (user_id, memory_id, title, content, summary, epistemic_status, change_type, change_reason,
              supersedes_version_id, retracted, valid_from, valid_to, origin, proposal_id, source_id, embedding)
  on public.memory_versions to authenticated;
grant update (sys_to, redacted_at, embedding) on public.memory_versions to authenticated;

grant insert (user_id, from_memory_id, to_memory_id, relation_type, reason, classification, origin, proposal_id, valid_from, valid_to)
  on public.memory_links to authenticated;
grant update (sys_to) on public.memory_links to authenticated;

grant insert (user_id, subject_version_id, subject_link_id, subject_message_id, subject_turn_id, subject_proposal_id,
              cited_chunk_id, cited_version_id, quote, stance) on public.evidence to authenticated;
grant update (support_check, sys_to) on public.evidence to authenticated;

grant insert (user_id, version_a, version_b, relation, explanation, detected_by) on public.conflicts to authenticated;
grant update (status, resolution) on public.conflicts to authenticated;

grant insert (user_id, origin, source_id, title) on public.review_batches to authenticated;
grant delete on public.review_batches to authenticated;

-- Proposals are written by the server with the user's JWT; status changes only via approve/reject.
grant insert (user_id, batch_id, type, payload, rationale, origin, source_id) on public.proposals to authenticated;

grant insert (user_id, question, frame, evidence_snapshot, token_budget) on public.council_sessions to authenticated;
grant update (frame, evidence_snapshot, status, tokens_used, decision_memory_id, decided_at) on public.council_sessions to authenticated;
grant insert (user_id, session_id, step, advisor, content, tokens_in, tokens_out) on public.council_turns to authenticated;

grant insert (user_id, status, stats, tokens_used) on public.dream_runs to authenticated;
grant update (status, stats, tokens_used, finished_at) on public.dream_runs to authenticated;

grant insert (user_id, title, as_of_sys, as_of_valid) on public.conversations to authenticated;
grant update (title, as_of_sys, as_of_valid) on public.conversations to authenticated;
grant delete on public.conversations to authenticated;
grant insert (user_id, conversation_id, role, content, claims, retrieval) on public.messages to authenticated;

grant insert (user_id, kind, model, tokens_in, tokens_out, latency_ms) on public.usage_events to authenticated;
-- audit_log: SELECT only (granted above); written exclusively by private.audit().

-- service_role (server-only key; bypasses RLS) — used for seeding and account administration only.
grant all on all tables in schema public to service_role;
grant usage on all sequences in schema public to service_role;

-- ── RPC permissions: authenticated only, never anon ─────────────────────────
grant execute on function
  public.create_memory(public.memory_kind, text, text, timestamptz, timestamptz, public.epistemic_status, text, uuid, public.knowledge_origin, uuid, extensions.vector),
  public.record_change(uuid, public.change_type, text, text, timestamptz, timestamptz, text, uuid, public.epistemic_status, integer, public.knowledge_origin, uuid, extensions.vector),
  public.merge_memories(uuid, uuid, text, public.knowledge_origin, uuid),
  public.create_link(uuid, uuid, public.relation_type, text, public.link_classification, timestamptz, timestamptz, public.knowledge_origin, uuid),
  public.retract_link(uuid),
  public.end_link(uuid, timestamptz),
  public.knowledge_at(timestamptz, timestamptz),
  public.memory_history(uuid),
  public.links_at(timestamptz, timestamptz),
  public.graph_neighbors(uuid[], integer, timestamptz, timestamptz, integer),
  public.evidence_for(uuid, uuid, timestamptz),
  public.search_knowledge(text, extensions.vector, timestamptz, timestamptz, integer),
  public.compare_versions(uuid, uuid),
  public.diff_snapshots(timestamptz, timestamptz, timestamptz, timestamptz),
  public.flag_conflict(uuid, uuid, public.conflict_relation, text, text),
  public.resolve_conflict(uuid, public.conflict_status, text),
  public.approve_proposal(uuid, jsonb),
  public.reject_proposal(uuid),
  public.approve_batch(uuid, uuid[]),
  public.reject_batch(uuid, uuid[]),
  public.delete_memory(uuid),
  public.source_dependents(uuid),
  public.delete_source(uuid),
  public.redact_version(uuid)
to authenticated;
grant execute on all functions in schema public to service_role;

-- ── Storage: private bucket, objects under "<user_id>/..." only ─────────────
insert into storage.buckets (id, name, public) values ('sources', 'sources', false)
  on conflict (id) do nothing;

create policy sources_owner_read on storage.objects for select to authenticated
  using (bucket_id = 'sources' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy sources_owner_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'sources' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy sources_owner_delete on storage.objects for delete to authenticated
  using (bucket_id = 'sources' and (storage.foldername(name))[1] = (select auth.uid())::text);
-- No UPDATE policy: stored originals are immutable.
