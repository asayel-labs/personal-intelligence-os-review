-- 0300 · Guard triggers (invariants enforced in the database for every code path) + audit.
-- Pattern: BEFORE INSERT forces system-controlled columns (system time, status, version_no);
-- BEFORE UPDATE allows only an explicit list of transitions and rejects everything else.

-- ── memory_versions ─────────────────────────────────────────────────────────
create function private.guard_versions() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  ignored constant text[] := array['sys_to','embedding','source_id','source_deleted','title','content',
                                   'summary','redacted_at','tsv','valid_period','sys_period','proposal_id'];
begin
  if tg_op = 'INSERT' then
    new.sys_from := private.now();   -- clients never choose system time
    new.sys_to := null;
    new.redacted_at := null;
    new.source_deleted := false;
    if new.origin <> 'user' and new.proposal_id is null then
      raise exception 'AI-originated knowledge requires an approved proposal' using errcode = '42501';
    end if;
    if new.change_type = 'carry' and new.supersedes_version_id is null then
      raise exception 'carry versions must reference the version they continue' using errcode = '23514';
    end if;
    -- Ownership first (uniform error, no existence oracle), then serialize numbering per memory.
    perform 1 from public.memories m where m.id = new.memory_id and m.user_id = new.user_id for update;
    if not found then
      raise exception 'memory not found for this owner' using errcode = '23503';
    end if;
    select coalesce(max(v.version_no), 0) + 1 into new.version_no
      from public.memory_versions v where v.memory_id = new.memory_id;
    return new;
  end if;

  -- UPDATE: content columns are immutable; only listed transitions are allowed.
  if (to_jsonb(old) - ignored) is distinct from (to_jsonb(new) - ignored) then
    raise exception 'memory_versions are append-only' using errcode = '42501';
  end if;

  if new.sys_to is distinct from old.sys_to then
    if old.sys_to is not null or new.sys_to is null then
      raise exception 'a version can be superseded only once' using errcode = '42501';
    end if;
    new.sys_to := private.now();
  end if;

  if new.redacted_at is distinct from old.redacted_at then
    if old.redacted_at is not null or new.redacted_at is null then
      raise exception 'redaction cannot be undone' using errcode = '42501';
    end if;
    new.redacted_at := private.now();
    new.title := null; new.content := null; new.summary := null; new.embedding := null;
  elsif new.title is distinct from old.title or new.content is distinct from old.content
        or new.summary is distinct from old.summary then
    raise exception 'version content is immutable; record a new version instead' using errcode = '42501';
  -- (compared as text: with search_path = '' the extension's = operator is not resolvable)
  elsif old.embedding is not null and new.embedding::text is distinct from old.embedding::text then
    raise exception 'embedding already set' using errcode = '42501';
  end if;

  -- FK detachments (ON DELETE SET NULL) are the only other permitted changes.
  if new.proposal_id is distinct from old.proposal_id and new.proposal_id is not null then
    raise exception 'proposal provenance is immutable' using errcode = '42501';
  end if;
  if new.source_id is distinct from old.source_id then
    if new.source_id is not null then
      raise exception 'a source can only be detached (on source deletion)' using errcode = '42501';
    end if;
    new.source_deleted := true;
  elsif new.source_deleted is distinct from old.source_deleted then
    raise exception 'source_deleted is system-controlled' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.memory_versions
  for each row execute function private.guard_versions();

-- ── memory_links ────────────────────────────────────────────────────────────
create function private.guard_links() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.sys_from := private.now();
    new.sys_to := null;
    if new.origin <> 'user' and new.proposal_id is null then
      raise exception 'AI-originated links require an approved proposal' using errcode = '42501';
    end if;
    return new;
  end if;
  -- (generated columns are not yet computed in BEFORE triggers, so they are excluded)
  if (to_jsonb(old) - array['sys_to','sys_period','valid_period','proposal_id'])
     is distinct from (to_jsonb(new) - array['sys_to','sys_period','valid_period','proposal_id'])
     or (new.proposal_id is distinct from old.proposal_id and new.proposal_id is not null) then
    raise exception 'memory_links are append-only; only superseding is allowed' using errcode = '42501';
  end if;
  if new.sys_to is distinct from old.sys_to then
    if old.sys_to is not null or new.sys_to is null then
      raise exception 'a link can be superseded only once' using errcode = '42501';
    end if;
    new.sys_to := private.now();
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.memory_links
  for each row execute function private.guard_links();

-- ── memories ────────────────────────────────────────────────────────────────
create function private.guard_memories() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := private.now();
    new.status := 'active';
    new.merged_into_id := null;
    return new;
  end if;
  if new.id <> old.id or new.user_id <> old.user_id or new.kind <> old.kind or new.created_at <> old.created_at then
    raise exception 'memory identity is immutable' using errcode = '42501';
  end if;
  -- Allowed: active → merged (with target); target cleared by FK when the target is deleted.
  if new.status is distinct from old.status and not (old.status = 'active' and new.status = 'merged' and new.merged_into_id is not null) then
    raise exception 'invalid memory status transition' using errcode = '42501';
  end if;
  if new.merged_into_id is distinct from old.merged_into_id and new.merged_into_id is not null and old.merged_into_id is not null then
    raise exception 'merge target cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.memories
  for each row execute function private.guard_memories();

-- ── sources & chunks (originals are immutable) ──────────────────────────────
create function private.guard_sources() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.ingested_at := private.now();
    new.trust := 'untrusted';
    return new;
  end if;
  if (to_jsonb(old) - 'storage_path') is distinct from (to_jsonb(new) - 'storage_path')
     or (old.storage_path is not null and new.storage_path is distinct from old.storage_path) then
    raise exception 'sources are immutable (storage_path may be set once)' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.sources
  for each row execute function private.guard_sources();

create function private.guard_chunks() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := private.now();
    return new;
  end if;
  if (to_jsonb(old) - array['embedding','tsv']) is distinct from (to_jsonb(new) - array['embedding','tsv'])
     or old.embedding is not null then
    raise exception 'source chunks are immutable (embedding may be set once)' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.source_chunks
  for each row execute function private.guard_chunks();

-- ── evidence ────────────────────────────────────────────────────────────────
create function private.guard_evidence() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.sys_from := private.now();
    new.sys_to := null;
    new.support_check := 'unchecked';   -- layer-2 result is written later, once
    return new;
  end if;
  if (to_jsonb(old) - array['support_check','sys_to','sys_period','quote'])
     is distinct from (to_jsonb(new) - array['support_check','sys_to','sys_period','quote']) then
    raise exception 'evidence is append-only' using errcode = '42501';
  end if;
  if new.support_check is distinct from old.support_check and old.support_check <> 'unchecked' then
    raise exception 'support check already recorded' using errcode = '42501';
  end if;
  if new.sys_to is distinct from old.sys_to then
    if old.sys_to is not null then raise exception 'evidence already superseded' using errcode = '42501'; end if;
    new.sys_to := private.now();
  end if;
  if new.quote is distinct from old.quote and new.quote is not null then
    raise exception 'quotes can only be redacted' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.evidence
  for each row execute function private.guard_evidence();

-- ── proposals ───────────────────────────────────────────────────────────────
create function private.guard_proposals() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.decided_at := null; new.applied := null;
    new.edited_payload := null; new.redacted_at := null; new.created_at := private.now();
    return new;
  end if;
  -- Redaction (source deleted / cited content deleted): content gone, structure kept.
  if new.redacted_at is distinct from old.redacted_at then
    if old.redacted_at is not null then raise exception 'already redacted' using errcode = '42501'; end if;
    new.redacted_at := private.now();
    new.payload := '{"redacted": true}'::jsonb; new.edited_payload := null; new.rationale := null;
    if old.status = 'pending' then new.status := 'rejected'; new.decided_at := private.now(); end if;
    return new;
  end if;
  if old.status <> 'pending' then
    if (to_jsonb(old) - array['batch_id','source_id']) is distinct from (to_jsonb(new) - array['batch_id','source_id']) then
      raise exception 'decided proposals are immutable' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.status = 'pending' then
    if (to_jsonb(old) - array['batch_id','source_id']) is distinct from (to_jsonb(new) - array['batch_id','source_id']) then
      raise exception 'pending proposals change only through approve/reject' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.payload is distinct from old.payload or new.type <> old.type or new.origin <> old.origin then
    raise exception 'proposal provenance is immutable' using errcode = '42501';
  end if;
  new.decided_at := private.now();
  return new;
end $$;
create trigger guard before insert or update on public.proposals
  for each row execute function private.guard_proposals();

-- ── conflicts ───────────────────────────────────────────────────────────────
create function private.guard_conflicts() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := private.now(); new.status := 'open'; new.resolved_at := null; new.resolution := null;
    return new;
  end if;
  if (to_jsonb(old) - array['status','resolution','resolved_at','explanation'])
     is distinct from (to_jsonb(new) - array['status','resolution','resolved_at','explanation']) then
    raise exception 'conflict identity is immutable' using errcode = '42501';
  end if;
  if new.explanation is distinct from old.explanation and new.explanation is not null then
    raise exception 'explanations can only be redacted' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if old.status <> 'open' or new.status = 'open' then
      raise exception 'only open conflicts can be resolved or dismissed' using errcode = '42501';
    end if;
    new.resolved_at := private.now();
  elsif new.resolution is distinct from old.resolution then
    raise exception 'resolution is recorded together with the status change' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.conflicts
  for each row execute function private.guard_conflicts();

-- ── messages / council turns: append-only, redactable ───────────────────────
create function private.guard_messages() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := private.now(); new.redacted_at := null;
    return new;
  end if;
  if new.redacted_at is not null and old.redacted_at is null then
    new.redacted_at := private.now(); new.content := null; new.claims := null; new.retrieval := null;
    return new;
  end if;
  raise exception 'messages are append-only' using errcode = '42501';
end $$;
create trigger guard before insert or update on public.messages
  for each row execute function private.guard_messages();

-- Bounded execution: at most 10 LLM turns per council session, enforced here.
create function private.guard_council_turns() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  if tg_op = 'INSERT' then
    new.created_at := private.now();
    perform 1 from public.council_sessions s where s.id = new.session_id and s.user_id = new.user_id for update;
    select count(*) into n from public.council_turns t where t.session_id = new.session_id;
    if n >= 10 then
      raise exception 'council session call budget exhausted (max 10 turns)' using errcode = '54000';
    end if;
    return new;
  end if;
  if new.content = '{"redacted": true}'::jsonb and (to_jsonb(old) - 'content') = (to_jsonb(new) - 'content') then
    return new;
  end if;
  raise exception 'council turns are append-only' using errcode = '42501';
end $$;
create trigger guard before insert or update on public.council_turns
  for each row execute function private.guard_council_turns();

alter table public.council_sessions add check (tokens_used <= token_budget);

create function private.stamp_created() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.created_at := private.now();
  return new;
end $$;
create trigger stamp before insert on public.review_batches for each row execute function private.stamp_created();
create trigger stamp before insert on public.usage_events for each row execute function private.stamp_created();
create trigger stamp before insert on public.conversations for each row execute function private.stamp_created();
create trigger stamp before insert on public.council_sessions for each row execute function private.stamp_created();
create trigger stamp before insert on public.dream_runs for each row execute function private.stamp_created();

-- ── Audit (ids + actions only) ──────────────────────────────────────────────
-- SECURITY DEFINER — justification: clients have no INSERT on audit_log (so they cannot forge or
-- flood it), yet their own writes must be audited. The function takes no caller input beyond the
-- triggering row, writes only ids/action names, and attributes the row to that row's owner.
create function private.audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r record := coalesce(new, old);
  act text := lower(tg_op);
begin
  if tg_op = 'UPDATE' then
    if tg_table_name = 'memory_versions' then
      act := case when new.redacted_at is not null and old.redacted_at is null then 'redact'
                  when new.sys_to is not null and old.sys_to is null then 'supersede'
                  when new.source_deleted and not old.source_deleted then 'source_detached'
                  else null end;
    elsif tg_table_name = 'proposals' then
      act := case when new.status <> old.status then new.status::text
                  when new.redacted_at is not null and old.redacted_at is null then 'redact' else null end;
    elsif tg_table_name = 'conflicts' then
      act := case when new.status <> old.status then new.status::text else null end;
    elsif tg_table_name = 'memory_links' then
      act := case when new.sys_to is not null and old.sys_to is null then 'supersede' else null end;
    elsif tg_table_name = 'memories' then
      act := case when new.status <> old.status then new.status::text else null end;
    else
      act := null;
    end if;
  end if;
  -- During account deletion the owner row is already gone; nothing to attribute.
  if act is not null and exists (select 1 from auth.users u where u.id = r.user_id) then
    insert into public.audit_log (user_id, action, target_type, target_id)
    values (r.user_id, act, tg_table_name, r.id);
  end if;
  return null;
end $$;

create trigger audit after insert or update or delete on public.memories for each row execute function private.audit();
create trigger audit after insert or update on public.memory_versions for each row execute function private.audit();
create trigger audit after insert or update or delete on public.memory_links for each row execute function private.audit();
create trigger audit after insert or delete on public.sources for each row execute function private.audit();
create trigger audit after update on public.proposals for each row execute function private.audit();
create trigger audit after update on public.conflicts for each row execute function private.audit();

-- ── Profile bootstrap ───────────────────────────────────────────────────────
-- SECURITY DEFINER — justification: fires on auth.users (owned by Supabase Auth), where the
-- signing-up user has no privileges. Inserts exactly one profile row for the new user id.
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- Trigger functions are not callable directly by clients.
revoke all on function private.guard_versions(), private.guard_links(), private.guard_memories(),
  private.guard_sources(), private.guard_chunks(), private.guard_evidence(), private.guard_proposals(),
  private.guard_conflicts(), private.guard_messages(), private.guard_council_turns(),
  private.stamp_created(), private.audit(), private.handle_new_user()
  from public, anon, authenticated;
