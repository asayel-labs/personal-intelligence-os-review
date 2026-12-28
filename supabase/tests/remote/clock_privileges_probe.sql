-- Remote, non-destructive privilege probe for private.clock and internal SECURITY DEFINER functions.
-- Safety layers (any one of them is sufficient to leave the database unchanged):
--   1. Everything runs inside BEGIN … ROLLBACK.
--   2. The DO block always ends with RAISE EXCEPTION, which aborts the whole transaction;
--      the results travel back inside that error message (no table is written to collect them,
--      not even a temp table).
--   3. Every attempted write sits in its own sub-block that raises 'ALLOWED' immediately after
--      the write, so even an unexpectedly successful write is rolled back on the spot.
-- The JWT subject is a synthetic UUID that matches no real user. No real row is read or written.
begin;
do $$
declare
  out jsonb := '[]'::jsonb;
begin
  -- ── As a signed-in user (synthetic subject) ──────────────────────────────
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000c10c","role":"authenticated"}', true);
  perform set_config('role', 'authenticated', true);
  out := out || jsonb_build_object('k', 'auth: private.now() returns a value', 'v', (private.now() is not null));
  out := out || jsonb_build_object('k', 'auth: clock rows visible (expected 0, empty in prod)', 'v', (select count(*) from private.clock));
  begin insert into private.clock values (true, '2000-01-01'); raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: insert clock', 'v', sqlstate || ' ' || sqlerrm); end;
  begin update private.clock set frozen_at = '2000-01-01'; raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: update clock', 'v', sqlstate || ' ' || sqlerrm); end;
  begin delete from private.clock; raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: delete clock', 'v', sqlstate || ' ' || sqlerrm); end;
  begin truncate private.clock; raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: truncate clock', 'v', sqlstate || ' ' || sqlerrm); end;
  begin perform private.apply_proposal(null::public.proposals, '{}'::jsonb); raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: call private.apply_proposal', 'v', sqlstate || ' ' || sqlerrm); end;
  begin perform private.redact_dependents(null, null, null); raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: call private.redact_dependents', 'v', sqlstate || ' ' || sqlerrm); end;
  begin insert into public.audit_log (user_id, action, target_type) values ('00000000-0000-4000-8000-00000000c10c', 'x', 'x'); raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: forge audit_log row', 'v', sqlstate || ' ' || sqlerrm); end;
  begin perform public.approve_proposal('00000000-0000-4000-8000-000000000000'); raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'auth: approve a proposal that is not theirs', 'v', sqlstate || ' ' || sqlerrm); end;
  out := out || jsonb_build_object('k', 'auth: memories visible to a user with no data', 'v', (select count(*) from public.memories));

  -- ── As anon ──────────────────────────────────────────────────────────────
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('role', 'anon', true);
  begin perform 1 from private.clock; raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'anon: read clock', 'v', sqlstate || ' ' || sqlerrm); end;
  begin perform count(*) from public.memories; raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'anon: read memories', 'v', sqlstate || ' ' || sqlerrm); end;
  begin perform public.knowledge_at(); raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'anon: call knowledge_at', 'v', sqlstate || ' ' || sqlerrm); end;
  begin perform public.approve_proposal('00000000-0000-4000-8000-000000000000'); raise exception 'ALLOWED';
  exception when others then out := out || jsonb_build_object('k', 'anon: call approve_proposal', 'v', sqlstate || ' ' || sqlerrm); end;

  -- Abort the whole transaction on purpose; the results are carried in the error text.
  raise exception 'PIOS_PROBE_RESULT %', out::text;
end $$;
rollback;
