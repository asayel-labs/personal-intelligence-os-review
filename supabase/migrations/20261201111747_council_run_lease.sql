-- 0900 · Council run lease (roadmap 3.1).
-- The Council runs one protocol step per server action. Without a claim, two tabs (or a retry
-- racing a slow request) could run the same step twice and spend model calls beyond the
-- 10-call bound. The council_turns trigger caps stored turns, but it cannot stop a
-- duplicate call that was already made. A short lease, taken atomically with database time
-- before any model call, makes "one runner per session" a database guarantee.
--
-- SECURITY INVOKER: runs as the signed-in user, so RLS limits it to the caller's own sessions.

alter table public.council_sessions
  add column run_lease uuid,
  add column run_lease_until timestamptz,
  add constraint council_sessions_run_lease_pair check ((run_lease is null) = (run_lease_until is null));

-- Release (clear the caller's own lease) is a plain column update, scoped by the token.
grant update (run_lease, run_lease_until) on public.council_sessions to authenticated;

-- Returns a fresh lease token when the session is runnable and no unexpired lease exists;
-- null otherwise (someone else holds it, the session is finished, or it is not the caller's).
-- Concurrent callers serialize on the row lock; the loser re-evaluates the predicate and gets null.
create function public.claim_council_run(p_session_id uuid, p_seconds integer default 330)
returns uuid
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_token uuid := gen_random_uuid();
  v_hit uuid;
begin
  if p_seconds is null or p_seconds < 30 or p_seconds > 900 then
    raise exception 'lease must be 30–900 seconds' using errcode = '22023';
  end if;
  update public.council_sessions s
     set run_lease = v_token,
         run_lease_until = private.now() + make_interval(secs => p_seconds)
   where s.id = p_session_id
     and s.user_id = v_uid
     and s.status in ('draft', 'running', 'awaiting_decision')
     and (s.run_lease_until is null or s.run_lease_until <= private.now())
  returning s.run_lease into v_hit;
  return v_hit;
end $$;

revoke all on function public.claim_council_run(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_council_run(uuid, integer) to authenticated, service_role;
