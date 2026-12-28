-- 1300 · Security hardening (independent security review 2026-12-01).
-- 1. Deleting/redacting knowledge also redacts the proposal that CREATED it (its payload, edited
--    payload and rationale hold the same content) — previously only proposals whose evidence cited
--    the version were redacted. Same for the proposal that created a link when the link is deleted.
-- 2. redact_version removes the content from the whole "carry" lineage (record_change re-asserts
--    unchanged content as carry versions), not just the one row.
-- 3. Exact usage sums in SQL (PostgREST caps row reads at max_rows, which undercounted budgets).
-- 4. Storage bucket limits mirror the app's upload checks (size, types) for direct Storage API use.

-- ── 1. Redaction of creating proposals ──────────────────────────────────────
create index if not exists proposals_applied_version on public.proposals ((applied ->> 'version_id')) where applied is not null;
create index if not exists proposals_applied_link on public.proposals ((applied ->> 'link_id')) where applied is not null;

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

-- SECURITY DEFINER — justification: clients cannot update proposals; deleting a link (directly or
-- by deleting a memory) must remove the reason text kept in the proposal that created it. Touches
-- only rows owned by the link's owner. Trigger-only (EXECUTE revoked).
create function private.on_link_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.proposals x set redacted_at = private.now()
  where x.user_id = old.user_id and x.redacted_at is null
    and x.applied is not null and x.applied ->> 'link_id' = old.id::text;
  return old;
end $$;
create trigger redact_proposals_on_delete before delete on public.memory_links
  for each row execute function private.on_link_removed();
revoke all on function private.on_link_removed() from public, anon, authenticated;

-- ── 2. Redaction covers the carry lineage ───────────────────────────────────
-- A carry version holds the same text as the version it continues (supersedes_version_id). The
-- lineage is: walk up through carry versions to the original, then every carry descending from it.
create or replace function public.redact_version(p_version_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_root uuid := p_version_id;
  v_parent uuid;
  v_type public.change_type;
  v_hops integer := 0;
begin
  select v.change_type, v.supersedes_version_id into v_type, v_parent
    from public.memory_versions v where v.id = p_version_id and v.user_id = v_uid;
  if not found then raise exception 'version not found or already redacted' using errcode = 'P0002'; end if;
  while v_type = 'carry' and v_parent is not null and v_hops < 1000 loop
    v_root := v_parent;
    select v.change_type, v.supersedes_version_id into v_type, v_parent
      from public.memory_versions v where v.id = v_root and v.user_id = v_uid;
    v_hops := v_hops + 1;
  end loop;

  update public.memory_versions set redacted_at = private.now()
   where user_id = v_uid and redacted_at is null and id in (
     with recursive lineage(id) as (
       select v_root
       union
       select c.id from public.memory_versions c join lineage l on c.supersedes_version_id = l.id
        where c.change_type = 'carry' and c.user_id = v_uid
     )
     select id from lineage);
  if not found then raise exception 'version not found or already redacted' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.redact_version(uuid) from public, anon;
grant execute on function public.redact_version(uuid) to authenticated, service_role;

-- ── 3. Exact usage sums (counts only; RLS scopes them to the caller) ────────
create function public.usage_tokens_since(p_since timestamptz) returns bigint
language sql stable security invoker set search_path = '' as $$
  select coalesce(sum(u.tokens_in + u.tokens_out), 0)::bigint from public.usage_events u where u.created_at >= p_since
$$;
create function public.usage_breakdown(p_since timestamptz)
returns table (kind text, model text, calls bigint, tokens_in bigint, tokens_out bigint)
language sql stable security invoker set search_path = '' as $$
  select u.kind, coalesce(u.model, ''), count(*), coalesce(sum(u.tokens_in), 0), coalesce(sum(u.tokens_out), 0)
  from public.usage_events u where u.created_at >= p_since
  group by u.kind, u.model
$$;
revoke all on function public.usage_tokens_since(timestamptz), public.usage_breakdown(timestamptz) from public, anon;
grant execute on function public.usage_tokens_since(timestamptz), public.usage_breakdown(timestamptz) to authenticated, service_role;

-- ── 4. Storage bucket limits (Supabase Storage columns; skipped where absent, e.g. local shim) ─
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'file_size_limit') then
    execute $q$update storage.buckets set file_size_limit = 10485760,
      allowed_mime_types = array['text/plain', 'text/markdown', 'application/pdf'] where id = 'sources'$q$;
  end if;
end $$;
