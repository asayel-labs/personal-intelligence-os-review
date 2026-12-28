-- Rollback for 20261221120000_v2_evolution.
-- Removes only what the migration added. Existing knowledge is untouched in both directions.
-- Consequence: owner relabels/re-domains and cached narratives are discarded (they are overrides and
-- derived output; versions, links, evidence and sources never depended on them). Usage rows of kind
-- 'evolution' (counts only) must be kept as cost history, so the old check constraint is restored
-- NOT VALID when such rows exist — nothing is deleted.
-- Run in one transaction, then: delete from supabase_migrations.schema_migrations where version = '20261221120000';
create or replace function private.redact_dependents(p_owner uuid, p_version_id uuid, p_chunk_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_ref jsonb := jsonb_build_array(jsonb_build_object('id', coalesce(p_version_id, p_chunk_id)));
begin
  update public.messages m set redacted_at = private.now()
  where m.user_id = p_owner and m.redacted_at is null and (
    m.id in (select e.subject_message_id from public.evidence e
             where e.user_id = p_owner and e.subject_message_id is not null
               and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id))
    or m.retrieval @> v_ref);

  update public.council_turns t set content = '{"redacted": true}'::jsonb
  where t.user_id = p_owner and t.content <> '{"redacted": true}'::jsonb and (
    t.id in (select e.subject_turn_id from public.evidence e
             where e.user_id = p_owner and e.subject_turn_id is not null
               and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id))
    or t.session_id in (select s.id from public.council_sessions s
                        where s.user_id = p_owner and s.evidence_snapshot @> v_ref));

  update public.proposals x set redacted_at = private.now()
  where x.user_id = p_owner and x.redacted_at is null
    and (x.id in (select e.subject_proposal_id from public.evidence e
                  where e.user_id = p_owner and e.subject_proposal_id is not null
                    and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id))
         -- the proposal that created this version (memory / decision / version proposals)
         or (p_version_id is not null and x.applied is not null and x.applied ->> 'version_id' = p_version_id::text));

  update public.evidence e set quote = null
  where e.user_id = p_owner and e.quote is not null
    and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id);

  if p_version_id is not null then
    update public.conflicts c set explanation = null
    where c.user_id = p_owner and c.explanation is not null
      and (c.version_a = p_version_id or c.version_b = p_version_id);
  end if;
end $$;
revoke all on function private.redact_dependents(uuid, uuid, uuid) from public, anon, authenticated;

drop function if exists public.set_change_label(uuid, public.change_label, text);
drop function if exists public.set_memory_domain(uuid, public.life_domain);
drop table if exists public.evolution_narratives;
drop table if exists public.memory_facets;
drop table if exists public.version_labels;
drop function if exists private.guard_overrides();
drop function if exists private.guard_narratives();
drop type if exists public.life_domain;
drop type if exists public.change_label;

alter table public.usage_events drop constraint usage_events_kind_check;
do $$
begin
  if exists (select 1 from public.usage_events where kind = 'evolution') then
    alter table public.usage_events add constraint usage_events_kind_check
      check (kind in ('embedding', 'extraction', 'assistant', 'council', 'dream', 'support_check')) not valid;
  else
    alter table public.usage_events add constraint usage_events_kind_check
      check (kind in ('embedding', 'extraction', 'assistant', 'council', 'dream', 'support_check'));
  end if;
end $$;
