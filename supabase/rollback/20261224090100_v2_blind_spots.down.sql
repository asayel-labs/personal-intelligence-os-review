-- Rollback for 20261224090100_v2_blind_spots. Removes only what the migration added.
-- Consequence: decisions about questions (answered, put off, ignored) are discarded, so those questions
-- may be asked again. Approved answers are ordinary knowledge and stay untouched.
-- Run in one transaction, then: delete from supabase_migrations.schema_migrations where version = '20261224090100';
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
         or (p_version_id is not null and x.applied is not null and x.applied ->> 'version_id' = p_version_id::text));

  update public.evidence e set quote = null
  where e.user_id = p_owner and e.quote is not null
    and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id);

  if p_version_id is not null then
    update public.conflicts c set explanation = null
    where c.user_id = p_owner and c.explanation is not null
      and (c.version_a = p_version_id or c.version_b = p_version_id);

    delete from public.evolution_narratives n
    where n.user_id = p_owner and n.cites @> v_ref;
  end if;
end $$;
revoke all on function private.redact_dependents(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.reset_demo() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_paths text[];
  v_seed jsonb;
begin
  if not coalesce((select p.is_demo from public.profiles p where p.user_id = v_uid), false) then
    raise exception 'reset is only available for the demo account' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('pios.seed_demo'));
  -- Throttle: one reset per account every 2 minutes (each reset re-seeds ~100 rows).
  if exists (select 1 from public.audit_log a where a.user_id = v_uid and a.action = 'reset_demo'
              and a.created_at > private.now() - interval '2 minutes') then
    raise exception 'the demo was reset moments ago' using errcode = '55P03';
  end if;
  select coalesce(array_agg(s.storage_path order by s.storage_path), '{}') into v_paths
    from public.sources s where s.user_id = v_uid and s.storage_path is not null;

  -- Leaves first, so no cascade has to rewrite an append-only row on its way out.
  delete from public.evidence where user_id = v_uid;
  delete from public.conflicts where user_id = v_uid;
  delete from public.council_turns where user_id = v_uid;
  delete from public.council_sessions where user_id = v_uid;
  delete from public.messages where user_id = v_uid;
  delete from public.conversations where user_id = v_uid;
  delete from public.memories where user_id = v_uid;          -- cascades versions and links
  delete from public.proposals where user_id = v_uid;
  delete from public.review_batches where user_id = v_uid;
  delete from public.sources where user_id = v_uid;           -- cascades chunks
  delete from public.dream_runs where user_id = v_uid;
  -- usage_events are kept: they back the hourly and daily AI budgets, so a reset must not refill them.
  -- Reset entries in the audit log are kept too (they back the throttle above).
  delete from public.audit_log where user_id = v_uid and action <> 'reset_demo';

  v_seed := private.seed_demo(v_uid);
  insert into public.audit_log (user_id, action, target_type, target_id) values (v_uid, 'reset_demo', 'profiles', v_uid);
  return jsonb_build_object('seeded', v_seed, 'storage_paths_to_remove', to_jsonb(v_paths));
end $$;
revoke all on function public.reset_demo() from public, anon, authenticated, service_role;
grant execute on function public.reset_demo() to authenticated;

drop table if exists public.gap_decisions;
drop function if exists private.guard_gap_decisions();
