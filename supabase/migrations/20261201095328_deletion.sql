-- 0600 · Deletion & redaction with dependency tracking.
-- Direct dependents are removed by FK cascades (versions, links, evidence, chunks, conflicts).
-- *Derived* outputs that may contain copies of the content — assistant messages, council turns,
-- proposals, conflict explanations, evidence quotes — are found through:
--   (a) evidence rows that cite the deleted version/chunk, and
--   (b) retrieval / evidence_snapshot lists of the form [{"type": "...", "id": "<uuid>"}]
-- and are redacted in place (structure kept, content removed).
-- Limits (honest): provider backups/PITR and AI-provider logs are outside this database.

create index messages_retrieval on public.messages using gin (retrieval jsonb_path_ops);
create index council_sessions_snapshot on public.council_sessions using gin (evidence_snapshot jsonb_path_ops);

-- SECURITY DEFINER — justification: clients have no UPDATE privilege on messages, council turns or
-- proposals content, yet deleting their own knowledge must purge copies held there. Only called by
-- triggers (EXECUTE revoked from clients); touches only rows owned by p_owner, the owner of the
-- row being deleted/redacted.
create function private.redact_dependents(p_owner uuid, p_version_id uuid, p_chunk_id uuid) returns void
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
    and x.id in (select e.subject_proposal_id from public.evidence e
                 where e.user_id = p_owner and e.subject_proposal_id is not null
                   and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id));

  update public.evidence e set quote = null
  where e.user_id = p_owner and e.quote is not null
    and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id);

  if p_version_id is not null then
    update public.conflicts c set explanation = null
    where c.user_id = p_owner and c.explanation is not null
      and (c.version_a = p_version_id or c.version_b = p_version_id);
  end if;
end $$;

create function private.on_version_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform private.redact_dependents(old.user_id, old.id, null);
    return old;
  end if;
  if new.redacted_at is not null and old.redacted_at is null then
    perform private.redact_dependents(new.user_id, new.id, null);
  end if;
  return new;
end $$;
create trigger redact_dependents_on_delete before delete on public.memory_versions
  for each row execute function private.on_version_removed();
create trigger redact_dependents_on_redact after update of redacted_at on public.memory_versions
  for each row execute function private.on_version_removed();

create function private.on_chunk_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.redact_dependents(old.user_id, null, old.id);
  return old;
end $$;
create trigger redact_dependents_on_delete before delete on public.source_chunks
  for each row execute function private.on_chunk_removed();

-- Proposals extracted from a deleted source keep their decision record but lose their content.
create function private.on_source_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.proposals x set redacted_at = private.now()
  where x.user_id = old.user_id and x.source_id = old.id and x.redacted_at is null;
  return old;
end $$;
create trigger redact_proposals_on_delete before delete on public.sources
  for each row execute function private.on_source_removed();

revoke all on function private.redact_dependents(uuid, uuid, uuid), private.on_version_removed(),
  private.on_chunk_removed(), private.on_source_removed() from public, anon, authenticated;

-- ── User-facing operations (SECURITY INVOKER: RLS decides what can be deleted) ──
create function public.delete_memory(p_memory_id uuid) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  delete from public.memories where id = p_memory_id and user_id = v_uid;
  return found;
end $$;

-- What will lose evidence if this source is deleted (shown to the user before confirming).
create function public.source_dependents(p_source_id uuid)
returns table (memory_id uuid, version_id uuid, via text)
language sql stable security invoker set search_path = '' as $$
  select v.memory_id, v.id, 'provenance' from public.memory_versions v
    where v.source_id = p_source_id and v.sys_to is null
  union
  select v.memory_id, v.id, 'evidence' from public.evidence e
    join public.source_chunks c on c.id = e.cited_chunk_id
    join public.memory_versions v on v.id = e.subject_version_id
    where c.source_id = p_source_id and v.sys_to is null
$$;

-- Deletes the database side and returns the storage path; the server then removes the object
-- through the Storage API (if that fails, the orphaned object is unreachable by any row and is
-- retried by cleanup).
create function public.delete_source(p_source_id uuid) returns text
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_path text;
begin
  delete from public.sources where id = p_source_id and user_id = v_uid returning storage_path into v_path;
  if not found then raise exception 'source not found' using errcode = 'P0002'; end if;
  return v_path;
end $$;

-- Remove one version's content while keeping the fact that it existed.
create function public.redact_version(p_version_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  update public.memory_versions set redacted_at = private.now()
    where id = p_version_id and user_id = v_uid and redacted_at is null;
  if not found then raise exception 'version not found or already redacted' using errcode = 'P0002'; end if;
end $$;
