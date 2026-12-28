-- Personal Evolution («تحوّلاتي»).
-- Additive only: two new enums, three new tables, a new usage kind, and one function extended.
-- Nothing existing is rewritten: no version, link, evidence or source row is touched, and no
-- existing column changes. Rule-based change labels and life domains are computed in code at read
-- time (lib/evolution); these tables hold only what code cannot recompute: the owner's own
-- corrections of a label or a domain, AI-suggested labels for ambiguous changes, and the cached
-- evidence-based narrative (a derived output).

-- ── Enums ───────────────────────────────────────────────────────────────────
-- What kind of change a version records (beside change_type, which records how it was written).
create type public.change_label as enum (
  'new_knowledge',  -- something began / became known
  'world_change',   -- reality changed (a real evolution)
  'status_change',  -- a project/goal changed state (active, paused, done…)
  'elaboration',    -- the same thing, described in more detail
  'rewording',      -- the same thing, said differently
  'restatement',    -- identical content re-asserted for a later period
  'correction',     -- the earlier record was wrong
  'retraction'      -- withdrawn without replacement
);
create type public.life_domain as enum (
  'career', 'education', 'skills', 'projects', 'goals', 'interests', 'priorities', 'preferences',
  'values', 'working_style', 'people', 'other'
);

-- ── Label overrides (append-only: a relabel closes the previous row) ────────
create table public.version_labels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  version_id uuid not null,
  label public.change_label not null,
  method text not null check (method in ('ai', 'user')),
  sys_from timestamptz not null default private.now(),
  sys_to timestamptz,
  unique (id, user_id),
  check (sys_to is null or sys_to >= sys_from),
  foreign key (version_id, user_id) references public.memory_versions (id, user_id) on delete cascade
);
create unique index version_labels_current on public.version_labels (user_id, version_id) where sys_to is null;
create index version_labels_user on public.version_labels (user_id, sys_from);

-- ── Domain overrides (same shape) ───────────────────────────────────────────
create table public.memory_facets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  memory_id uuid not null,
  domain public.life_domain not null,
  method text not null check (method in ('ai', 'user')),
  sys_from timestamptz not null default private.now(),
  sys_to timestamptz,
  unique (id, user_id),
  check (sys_to is null or sys_to >= sys_from),
  foreign key (memory_id, user_id) references public.memories (id, user_id) on delete cascade
);
create unique index memory_facets_current on public.memory_facets (user_id, memory_id) where sys_to is null;
create index memory_facets_user on public.memory_facets (user_id, sys_from);

-- ── Narrative cache (derived output; never knowledge) ───────────────────────
-- `cites` holds [{"id": <version uuid>}, …] for every version the narrative's input or claims used,
-- so deleting or redacting any of them removes the narrative (private.redact_dependents below).
create table public.evolution_narratives (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  selection_key text not null check (char_length(selection_key) <= 200),
  input_hash text not null check (input_hash ~ '^[0-9a-f]{64}$'),
  locale text not null check (locale in ('ar', 'en')),
  claims jsonb not null check (jsonb_typeof(claims) = 'array'),
  cites jsonb not null default '[]'::jsonb check (jsonb_typeof(cites) = 'array'),
  model text check (char_length(model) <= 100),
  support_checked boolean not null default false,
  created_at timestamptz not null default private.now(),
  unique (id, user_id),
  unique (user_id, selection_key, input_hash, locale)
);
create index evolution_narratives_cites on public.evolution_narratives using gin (cites jsonb_path_ops);

-- ── Guards: only the closing of a current row is an allowed update ──────────
create function private.guard_overrides() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.sys_from := private.now();
    new.sys_to := null;
    return new;
  end if;
  if old.sys_to is not null then
    raise exception 'a closed override is history and cannot change' using errcode = '42501';
  end if;
  if new.sys_to is null or (to_jsonb(new) - 'sys_to') <> (to_jsonb(old) - 'sys_to') then
    raise exception 'only closing an override is allowed' using errcode = '42501';
  end if;
  new.sys_to := greatest(private.now(), old.sys_from);
  return new;
end $$;
create trigger guard before insert or update on public.version_labels
  for each row execute function private.guard_overrides();
create trigger guard before insert or update on public.memory_facets
  for each row execute function private.guard_overrides();

create function private.guard_narratives() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'a narrative is replaced, never edited' using errcode = '42501';
  end if;
  new.created_at := private.now();
  return new;
end $$;
create trigger guard before insert or update on public.evolution_narratives
  for each row execute function private.guard_narratives();

-- ── RLS and least-privilege grants ──────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['version_labels', 'memory_facets', 'evolution_narratives'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy owner_select on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check (user_id = (select auth.uid()))', t);
    execute format('create policy owner_update on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using (user_id = (select auth.uid()))', t);
  end loop;
end $$;

grant select on public.version_labels, public.memory_facets, public.evolution_narratives to authenticated;
grant insert (user_id, version_id, label, method) on public.version_labels to authenticated;
grant update (sys_to) on public.version_labels to authenticated;
grant insert (user_id, memory_id, domain, method) on public.memory_facets to authenticated;
grant update (sys_to) on public.memory_facets to authenticated;
grant insert (user_id, selection_key, input_hash, locale, claims, cites, model, support_checked) on public.evolution_narratives to authenticated;
grant delete on public.evolution_narratives to authenticated;

-- Relabel / re-domain in one statement each (close the current override, write the new one).
create function public.set_change_label(p_version_id uuid, p_label public.change_label, p_method text default 'user')
returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_id uuid;
begin
  if p_method not in ('ai', 'user') then
    raise exception 'method must be ai or user' using errcode = '22023';
  end if;
  -- RLS hides other users' versions: not visible = not found (no existence leak).
  if not exists (select 1 from public.memory_versions v where v.id = p_version_id) then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  -- A user decision is never overwritten by an AI suggestion.
  if p_method = 'ai' and exists (select 1 from public.version_labels l
                                 where l.version_id = p_version_id and l.sys_to is null and l.method = 'user') then
    return null;
  end if;
  update public.version_labels set sys_to = private.now() where version_id = p_version_id and sys_to is null;
  insert into public.version_labels (user_id, version_id, label, method)
  values ((select auth.uid()), p_version_id, p_label, p_method) returning id into v_id;
  return v_id;
end $$;

create function public.set_memory_domain(p_memory_id uuid, p_domain public.life_domain)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_id uuid;
begin
  if not exists (select 1 from public.memories m where m.id = p_memory_id) then
    raise exception 'memory not found' using errcode = 'P0002';
  end if;
  update public.memory_facets set sys_to = private.now() where memory_id = p_memory_id and sys_to is null;
  insert into public.memory_facets (user_id, memory_id, domain, method)
  values ((select auth.uid()), p_memory_id, p_domain, 'user') returning id into v_id;
  return v_id;
end $$;
revoke all on function public.set_change_label(uuid, public.change_label, text) from public, anon, authenticated;
revoke all on function public.set_memory_domain(uuid, public.life_domain) from public, anon, authenticated;
revoke all on function private.guard_overrides() from public, anon, authenticated;
revoke all on function private.guard_narratives() from public, anon, authenticated;
grant execute on function public.set_change_label(uuid, public.change_label, text) to authenticated;
grant execute on function public.set_memory_domain(uuid, public.life_domain) to authenticated;

-- ── Usage kind for the narrative call ───────────────────────────────────────
alter table public.usage_events drop constraint usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check
  check (kind in ('embedding', 'extraction', 'assistant', 'council', 'dream', 'support_check', 'evolution'));

-- ── Deletion covers the narrative cache ─────────────────────────────────────
-- Same body as security_hardening, plus: any cached narrative that used the deleted/redacted
-- version is removed (derived output; it is regenerated on demand from what remains).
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

comment on table public.version_labels is 'Owner/AI overrides of the rule-computed change label of a version (append-only).';
comment on table public.memory_facets is 'Owner overrides of the rule-computed life domain of a memory (append-only).';
comment on table public.evolution_narratives is 'Cached evidence-based narrative (derived output, deleted with any version it used).';
