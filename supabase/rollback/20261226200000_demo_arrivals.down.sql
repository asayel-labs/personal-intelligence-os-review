-- Restores reset_demo as in 20261224090100 and removes the demo arrivals. Rows already seeded go with the next reset.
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

  delete from public.gap_decisions where user_id = v_uid;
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
drop function private.seed_demo_arrivals(uuid);
drop function private.demo_arrival(uuid, text, text, text, public.proposal_type, jsonb);
