-- 1400 · Account deletion, Council session deletion, re-authentication throttle.
-- 1. Failed password re-authentication is recorded (ids/actions only) so the server can bound
--    attempts per user.
-- 2. A user can delete one of their Council sessions: its turns and their evidence go by FK
--    cascade; the decision proposal it produced is redacted, its evidence and review batch removed;
--    a decision memory already approved from it stays (it is the user's knowledge).
-- 3. A signed-in user can delete their whole account; the demo account cannot be deleted.
-- All UPDATE/DELETE statements carry WHERE clauses (Supabase safeupdate on API connections).

-- ── 1. Re-authentication failures ───────────────────────────────────────────
-- Clients still cannot write arbitrary audit rows: the column grant plus this RESTRICTIVE policy
-- admits exactly one action, attributed to the caller (owner_insert already requires
-- user_id = auth.uid()); id and created_at are system-set.
grant insert (user_id, action, target_type) on public.audit_log to authenticated;
create policy reauth_failure_only on public.audit_log as restrictive for insert to authenticated
  with check (action = 'reauth_failed' and target_type = 'auth' and target_id is null);

-- ── 2. Council session deletion ─────────────────────────────────────────────
grant delete on public.council_sessions to authenticated;   -- RLS owner_delete scopes it

-- SECURITY DEFINER — justification: clients cannot update proposals, delete evidence or rewrite
-- review batches, yet deleting a Council session must remove the copies of its deliberation held
-- there (the decision proposal's payload and rationale, its citations, and the batch titled with
-- the question). Trigger-only (EXECUTE revoked); touches only rows owned by the session's owner.
-- A decision memory already approved from the session is NOT touched: its versions, evidence and
-- links belong to the user's knowledge; only the session's pointer to it disappears with the row.
create function private.on_council_session_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_props uuid[];
  v_batches uuid[];
begin
  select coalesce(array_agg(x.id), '{}'), coalesce(array_agg(distinct x.batch_id) filter (where x.batch_id is not null), '{}')
    into v_props, v_batches
    from public.proposals x
   where x.user_id = old.user_id and x.origin = 'council'
     and x.payload @> jsonb_build_object('council_session_id', old.id::text);

  -- Content goes, the decision record stays (a pending proposal becomes rejected: guard_proposals).
  update public.proposals x set redacted_at = private.now()
   where x.user_id = old.user_id and x.redacted_at is null and x.id = any (v_props);

  -- The session's own citations (the approved decision version keeps its copied evidence).
  delete from public.evidence e
   where e.user_id = old.user_id and e.subject_proposal_id = any (v_props);

  -- Its review batch carries the question as title. Also catches the batch of a proposal that was
  -- already redacted (payload gone) by title, but never a batch that still holds another live
  -- proposal (a restarted session with the same question keeps its batch).
  delete from public.review_batches b
   where b.user_id = old.user_id and b.origin = 'council'
     and (b.id = any (v_batches) or b.title = left(old.question, 300))
     and not exists (select 1 from public.proposals p
                      where p.batch_id = b.id and p.redacted_at is null and not (p.id = any (v_props)));
  return old;
end $$;
create trigger redact_derived_on_delete before delete on public.council_sessions
  for each row execute function private.on_council_session_removed();
revoke all on function private.on_council_session_removed() from public, anon, authenticated;

-- Session deletions are audited like other deletions (ids and action only).
create trigger audit after delete on public.council_sessions
  for each row execute function private.audit();

-- SECURITY INVOKER: RLS decides which session can be deleted (only the caller's own).
create function public.delete_council_session(p_session_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  delete from public.council_sessions where id = p_session_id and user_id = v_uid;
  if not found then raise exception 'council session not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.delete_council_session(uuid) from public, anon, authenticated;
grant execute on function public.delete_council_session(uuid) to authenticated, service_role;

-- ── 3. Account deletion ─────────────────────────────────────────────────────
-- Re-authentication freshness, enforced in the database too: the access token's `amr`
-- claim must carry a password sign-in within the last five minutes (+60 s clock tolerance), the
-- same rule the server checks (lib/auth/reauth-policy.ts). Without it, any valid token could call
-- delete_account() directly through the API and skip the server's re-authentication step.
-- A refreshed token keeps the original sign-in timestamp, so it never looks fresh.
create function private.recent_password_auth(p_window_seconds int default 300) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((
    select max((e ->> 'timestamp')::numeric)
      from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) e
     where jsonb_typeof(e) = 'object' and e ->> 'method' = 'password' and jsonb_typeof(e -> 'timestamp') = 'number'
  ) between extract(epoch from statement_timestamp()) - p_window_seconds
        and extract(epoch from statement_timestamp()) + 60, false)
$$;
revoke all on function private.recent_password_auth(int) from public, anon, authenticated;

-- SECURITY DEFINER — justification: there is no service-role key in the app, and clients have no
-- DELETE privilege on their append-only history (versions, links, evidence, proposals, council
-- data, usage, audit) nor on auth.users, yet a user must be able to erase their own account.
-- Callable only by a signed-in user (EXECUTE for authenticated only; private.require_user());
-- every statement is restricted to user_id / id = auth.uid(), so no other account is ever touched.
-- Refuses the shared demo account (is_demo, a flag clients cannot set) so guests cannot remove
-- it. Requires a password sign-in within the last five minutes (checked here and by the server).
-- Storage objects cannot be removed from SQL; their paths are returned so the server removes them
-- through the Storage API (it also removes them before calling, see lib/auth/account.ts).
create function public.delete_account() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_paths text[];
begin
  if coalesce((select p.is_demo from public.profiles p where p.user_id = v_uid), false) then
    raise exception 'the demo account cannot be deleted' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.users u where u.id = v_uid) then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if not private.recent_password_auth() then
    raise exception 'recent re-authentication required' using errcode = '42501';
  end if;
  -- One deletion per account at a time (a double submit waits, then finds nothing left).
  perform pg_advisory_xact_lock(hashtext('pios.delete_account'), hashtext(v_uid::text));

  select coalesce(array_agg(s.storage_path order by s.storage_path), '{}') into v_paths
    from public.sources s where s.user_id = v_uid and s.storage_path is not null;

  -- Leaves first (same order as reset_demo), so no cascade rewrites an append-only row on its way out.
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
  -- The account is gone: its usage and audit rows go too (no row may outlive auth.users).
  delete from public.usage_events where user_id = v_uid;
  delete from public.audit_log where user_id = v_uid;
  delete from public.profiles where user_id = v_uid;
  -- Supabase Auth cascades identities, sessions and refresh tokens from auth.users.
  delete from auth.users where id = v_uid;

  return jsonb_build_object('storage_paths_to_remove', to_jsonb(v_paths));
end $$;
revoke all on function public.delete_account() from public, anon, authenticated, service_role;
grant execute on function public.delete_account() to authenticated;
