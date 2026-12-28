-- 0400 · Bitemporal memory & temporal knowledge graph: mutations and as-of queries.
-- All functions are SECURITY INVOKER: they run with the caller's privileges, so RLS and the
-- guard triggers apply. Each mutation also checks ownership explicitly (defense in depth).

-- ── One write timestamp per operation ───────────────────────────────────────
-- Taken AFTER the row lock is acquired, so a transaction that waited for another always
-- writes a later system time. Closing a version (sys_to = T) and inserting its successors
-- (sys_from = T) then share exactly T: no gap and no overlap in system time.
create or replace function private.now() returns timestamptz
language sql volatile set search_path = '' as $$
  select coalesce(
    (select c.frozen_at from private.clock c),
    nullif(current_setting('pios.write_time', true), '')::timestamptz,
    clock_timestamp()
  )
$$;

create function private.begin_write() returns timestamptz
language plpgsql volatile set search_path = '' as $$
declare t timestamptz := coalesce((select c.frozen_at from private.clock c), clock_timestamp());
begin
  perform set_config('pios.write_time', t::text, true);
  return t;
end $$;

create function private.end_write() returns void
language sql volatile set search_path = '' as $$
  select set_config('pios.write_time', '', true);
$$;

create function private.require_user() returns uuid
language plpgsql stable set search_path = '' as $$
declare v uuid := auth.uid();
begin
  if v is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  return v;
end $$;

create function private.check_interval(p_from timestamptz, p_to timestamptz) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_from is null or not isfinite(p_from) then
    raise exception 'valid_from must be a finite timestamp' using errcode = '22023';
  end if;
  if p_to is not null and (not isfinite(p_to) or p_to <= p_from) then
    raise exception 'invalid half-open interval [%, %): valid_to must be after valid_from', p_from, p_to using errcode = '22023';
  end if;
end $$;

revoke all on function private.begin_write(), private.end_write(), private.require_user(),
  private.check_interval(timestamptz, timestamptz) from public, anon;
grant execute on function private.begin_write(), private.end_write(), private.require_user(),
  private.check_interval(timestamptz, timestamptz) to authenticated, service_role;

-- ── create_memory ───────────────────────────────────────────────────────────
create function public.create_memory(
  p_kind public.memory_kind,
  p_title text,
  p_content text,
  p_valid_from timestamptz default null,
  p_valid_to timestamptz default null,
  p_epistemic public.epistemic_status default 'fact',
  p_reason text default null,
  p_source_id uuid default null,
  p_origin public.knowledge_origin default 'user',
  p_proposal_id uuid default null,
  p_embedding extensions.vector default null
) returns table (memory_id uuid, version_id uuid)
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid uuid := private.require_user();
  v_now timestamptz := private.begin_write();
  v_mem uuid;
  v_ver uuid;
  v_from timestamptz := coalesce(p_valid_from, v_now);
begin
  if p_title is null or btrim(p_title) = '' or p_content is null or btrim(p_content) = '' then
    raise exception 'title and content are required' using errcode = '22023';
  end if;
  perform private.check_interval(v_from, p_valid_to);
  insert into public.memories (user_id, kind) values (v_uid, p_kind) returning id into v_mem;
  insert into public.memory_versions (user_id, memory_id, title, content, epistemic_status, change_type,
      change_reason, valid_from, valid_to, origin, proposal_id, source_id, embedding)
    values (v_uid, v_mem, btrim(p_title), p_content, p_epistemic, 'create',
      p_reason, v_from, p_valid_to, p_origin, p_proposal_id, p_source_id, p_embedding)
    returning id into v_ver;
  perform private.end_write();
  return query select v_mem, v_ver;
end $$;

-- ── record_change: update (world changed) · correct (record was wrong) · retract ──
-- Mechanics are identical; the meaning differs and is preserved in change_type.
-- Every current version whose valid period overlaps [p_valid_from, p_valid_to) is closed in
-- system time (never edited, never deleted) and its non-overlapping remainders are re-asserted
-- as 'carry' versions. The new version (or retraction tombstone) covers the given period.
create function public.record_change(
  p_memory_id uuid,
  p_change_type public.change_type,
  p_title text,
  p_content text,
  p_valid_from timestamptz,
  p_valid_to timestamptz default null,
  p_reason text default null,
  p_source_id uuid default null,
  p_epistemic public.epistemic_status default null,
  p_expected_version integer default null,
  p_origin public.knowledge_origin default 'user',
  p_proposal_id uuid default null,
  p_embedding extensions.vector default null
) returns uuid
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid uuid := private.require_user();
  v_mem public.memories%rowtype;
  v_max integer;
  v_period tstzrange;
  v_first uuid;
  v_new uuid;
  v_ep public.epistemic_status;
  v_retract boolean := p_change_type = 'retract';
  r public.memory_versions%rowtype;
begin
  if p_change_type not in ('update', 'correct', 'retract') then
    raise exception 'change_type must be update, correct or retract' using errcode = '22023';
  end if;
  perform private.check_interval(p_valid_from, p_valid_to);
  if not v_retract and (p_title is null or btrim(p_title) = '' or p_content is null or btrim(p_content) = '') then
    raise exception 'title and content are required' using errcode = '22023';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'every change needs a reason' using errcode = '22023';
  end if;

  -- Concurrency: serialize writers on the memory row, then take the write time.
  select * into v_mem from public.memories m where m.id = p_memory_id for update;
  if not found or v_mem.user_id <> v_uid then
    raise exception 'memory not found' using errcode = 'P0002';
  end if;
  if v_mem.status <> 'active' then
    raise exception 'memory was merged; change the surviving memory instead' using errcode = '55000';
  end if;
  perform private.begin_write();

  select coalesce(max(v.version_no), 0) into v_max from public.memory_versions v where v.memory_id = p_memory_id;
  if p_expected_version is not null and p_expected_version <> v_max then
    raise exception 'stale write: expected version %, current version is %', p_expected_version, v_max
      using errcode = '40001';
  end if;

  v_period := tstzrange(p_valid_from, p_valid_to, '[)');
  if v_retract and not exists (
    select 1 from public.memory_versions v
    where v.memory_id = p_memory_id and v.sys_to is null and not v.retracted and v.valid_period && v_period
  ) then
    raise exception 'nothing to retract in [%, %)', p_valid_from, p_valid_to using errcode = '22023';
  end if;
  select v.epistemic_status into v_ep from public.memory_versions v
    where v.memory_id = p_memory_id and v.sys_to is null and not v.retracted
    order by v.valid_from desc limit 1;
  v_ep := coalesce(p_epistemic, v_ep, 'fact');

  for r in
    select * from public.memory_versions v
    where v.memory_id = p_memory_id and v.sys_to is null and v.valid_period && v_period
    order by v.valid_from
  loop
    v_first := coalesce(v_first, r.id);
    update public.memory_versions set sys_to = private.now() where id = r.id;
    -- Re-assert what is still believed outside the changed period (redacted content is not carried).
    if r.redacted_at is null and r.valid_from < p_valid_from then
      insert into public.memory_versions (user_id, memory_id, title, content, summary, epistemic_status,
          change_type, change_reason, supersedes_version_id, retracted, valid_from, valid_to, origin,
          proposal_id, source_id, embedding)
        values (v_uid, p_memory_id, r.title, r.content, r.summary, r.epistemic_status,
          'carry', null, r.id, r.retracted, r.valid_from, p_valid_from, r.origin,
          r.proposal_id, r.source_id, r.embedding);
    end if;
    if r.redacted_at is null and p_valid_to is not null and (r.valid_to is null or r.valid_to > p_valid_to) then
      insert into public.memory_versions (user_id, memory_id, title, content, summary, epistemic_status,
          change_type, change_reason, supersedes_version_id, retracted, valid_from, valid_to, origin,
          proposal_id, source_id, embedding)
        values (v_uid, p_memory_id, r.title, r.content, r.summary, r.epistemic_status,
          'carry', null, r.id, r.retracted, p_valid_to, r.valid_to, r.origin,
          r.proposal_id, r.source_id, r.embedding);
    end if;
  end loop;

  insert into public.memory_versions (user_id, memory_id, title, content, epistemic_status, change_type,
      change_reason, supersedes_version_id, retracted, valid_from, valid_to, origin, proposal_id, source_id, embedding)
    values (v_uid, p_memory_id,
      case when v_retract then null else btrim(p_title) end,
      case when v_retract then null else p_content end,
      v_ep, p_change_type, p_reason, v_first, v_retract, p_valid_from, p_valid_to,
      p_origin, p_proposal_id, p_source_id, case when v_retract then null else p_embedding end)
    returning id into v_new;
  perform private.end_write();
  return v_new;
end $$;

-- ── merge_memories: fold a duplicate into a surviving memory ────────────────
create function public.merge_memories(
  p_keep uuid,
  p_merge uuid,
  p_reason text,
  p_origin public.knowledge_origin default 'user',
  p_proposal_id uuid default null
) returns uuid
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid uuid := private.require_user();
  v_n integer;
  v_first uuid;
  v_from timestamptz;
  l public.memory_links%rowtype;
  v_other uuid;
begin
  if p_keep = p_merge then raise exception 'cannot merge a memory into itself' using errcode = '22023'; end if;
  if p_reason is null or btrim(p_reason) = '' then raise exception 'a merge needs a reason' using errcode = '22023'; end if;
  -- Lock both rows in a stable order (deadlock-safe).
  select count(*) into v_n from (
    select m.id from public.memories m
    where m.id in (p_keep, p_merge) and m.user_id = v_uid and m.status = 'active'
    order by m.id for update
  ) s;
  if v_n <> 2 then raise exception 'both memories must exist, be yours and be active' using errcode = 'P0002'; end if;
  perform private.begin_write();

  select min(v.valid_from), (array_agg(v.id order by v.valid_from))[1] into v_from, v_first
    from public.memory_versions v where v.memory_id = p_merge and v.sys_to is null;
  update public.memory_versions set sys_to = private.now() where memory_id = p_merge and sys_to is null;
  insert into public.memory_versions (user_id, memory_id, epistemic_status, change_type, change_reason,
      supersedes_version_id, retracted, valid_from, valid_to, origin, proposal_id)
    values (v_uid, p_merge, 'fact', 'merge', p_reason, v_first, true, coalesce(v_from, private.now()), null,
      p_origin, p_proposal_id);
  update public.memories set status = 'merged', merged_into_id = p_keep where id = p_merge;

  -- Re-point current links to the survivor (history of the old links is kept).
  for l in select * from public.memory_links k
           where k.sys_to is null and (k.from_memory_id = p_merge or k.to_memory_id = p_merge)
  loop
    update public.memory_links set sys_to = private.now() where id = l.id;
    v_other := case when l.from_memory_id = p_merge then l.to_memory_id else l.from_memory_id end;
    continue when v_other = p_keep;
    if not exists (
      select 1 from public.memory_links k
      where k.sys_to is null and k.relation_type = l.relation_type
        and k.from_memory_id = case when l.from_memory_id = p_merge then p_keep else l.from_memory_id end
        and k.to_memory_id = case when l.to_memory_id = p_merge then p_keep else l.to_memory_id end
        and k.valid_period && l.valid_period
    ) then
      insert into public.memory_links (user_id, from_memory_id, to_memory_id, relation_type, reason,
          classification, origin, proposal_id, valid_from, valid_to)
        values (v_uid,
          case when l.from_memory_id = p_merge then p_keep else l.from_memory_id end,
          case when l.to_memory_id = p_merge then p_keep else l.to_memory_id end,
          l.relation_type, l.reason, l.classification, l.origin, l.proposal_id, l.valid_from, l.valid_to);
    end if;
  end loop;

  insert into public.memory_links (user_id, from_memory_id, to_memory_id, relation_type, reason,
      classification, origin, proposal_id, valid_from)
    values (v_uid, p_merge, p_keep, 'merged_into', p_reason, 'user', p_origin, p_proposal_id, coalesce(v_from, private.now()));
  perform private.end_write();
  return p_keep;
end $$;

-- ── Links ───────────────────────────────────────────────────────────────────
create function public.create_link(
  p_from uuid,
  p_to uuid,
  p_relation public.relation_type,
  p_reason text,
  p_classification public.link_classification default 'user',
  p_valid_from timestamptz default null,
  p_valid_to timestamptz default null,
  p_origin public.knowledge_origin default 'user',
  p_proposal_id uuid default null
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_id uuid;
  v_from timestamptz;
begin
  if (select count(*) from public.memories m where m.id in (p_from, p_to) and m.user_id = v_uid and m.status = 'active') <> 2 then
    raise exception 'both memories must exist, be yours and be active' using errcode = 'P0002';
  end if;
  v_from := coalesce(p_valid_from, private.begin_write());
  if p_valid_from is not null then perform private.begin_write(); end if;
  perform private.check_interval(v_from, p_valid_to);
  insert into public.memory_links (user_id, from_memory_id, to_memory_id, relation_type, reason,
      classification, origin, proposal_id, valid_from, valid_to)
    values (v_uid, p_from, p_to, p_relation, btrim(p_reason), p_classification, p_origin, p_proposal_id, v_from, p_valid_to)
    returning id into v_id;
  perform private.end_write();
  return v_id;
end $$;

-- Withdraw a link in system time (it was wrong / no longer believed). History is kept.
create function public.retract_link(p_link_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  perform 1 from public.memory_links l where l.id = p_link_id and l.user_id = v_uid and l.sys_to is null for update;
  if not found then raise exception 'current link not found' using errcode = 'P0002'; end if;
  perform private.begin_write();
  update public.memory_links set sys_to = private.now() where id = p_link_id;
  perform private.end_write();
end $$;

-- End a link in valid time (the relationship stopped being true at p_valid_to).
create function public.end_link(p_link_id uuid, p_valid_to timestamptz) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  l public.memory_links%rowtype;
  v_id uuid;
begin
  select * into l from public.memory_links k where k.id = p_link_id and k.user_id = v_uid and k.sys_to is null for update;
  if not found then raise exception 'current link not found' using errcode = 'P0002'; end if;
  perform private.check_interval(l.valid_from, p_valid_to);
  if l.valid_to is not null and p_valid_to >= l.valid_to then
    raise exception 'link already ends at or before %', l.valid_to using errcode = '22023';
  end if;
  perform private.begin_write();
  update public.memory_links set sys_to = private.now() where id = l.id;
  insert into public.memory_links (user_id, from_memory_id, to_memory_id, relation_type, reason,
      classification, origin, proposal_id, valid_from, valid_to)
    values (v_uid, l.from_memory_id, l.to_memory_id, l.relation_type, l.reason, l.classification,
      l.origin, l.proposal_id, l.valid_from, p_valid_to)
    returning id into v_id;
  perform private.end_write();
  return v_id;
end $$;

-- ── As-of queries ───────────────────────────────────────────────────────────
-- knowledge_at(sys, valid): what the brain believed at system time `sys` about valid time `valid`.
--   "As recorded on t"  → knowledge_at(t, t)
--   "As it was true on t" (current knowledge) → knowledge_at(now, t)
create function public.knowledge_at(p_sys timestamptz default null, p_valid timestamptz default null)
returns table (
  memory_id uuid, kind public.memory_kind, version_id uuid, version_no integer, title text, content text,
  epistemic_status public.epistemic_status, change_type public.change_type, change_reason text,
  valid_from timestamptz, valid_to timestamptz, sys_from timestamptz, sys_to timestamptz,
  origin public.knowledge_origin, source_id uuid, source_deleted boolean
)
language sql stable security invoker set search_path = '' as $$
  select v.memory_id, m.kind, v.id, v.version_no, v.title, v.content, v.epistemic_status, v.change_type,
         v.change_reason, v.valid_from, v.valid_to, v.sys_from, v.sys_to, v.origin, v.source_id, v.source_deleted
  from public.memory_versions v
  join public.memories m on m.id = v.memory_id
  where v.sys_period @> coalesce(p_sys, private.now())
    and v.valid_period @> coalesce(p_valid, coalesce(p_sys, private.now()))
    and not v.retracted
    and v.redacted_at is null
$$;

-- Full history of one memory, including superseded, retracted and redacted (content-less) rows.
create function public.memory_history(p_memory_id uuid)
returns table (
  version_id uuid, version_no integer, title text, content text, epistemic_status public.epistemic_status,
  change_type public.change_type, change_reason text, supersedes_version_id uuid, retracted boolean,
  valid_from timestamptz, valid_to timestamptz, sys_from timestamptz, sys_to timestamptz,
  origin public.knowledge_origin, proposal_id uuid, source_id uuid, source_deleted boolean, redacted_at timestamptz
)
language sql stable security invoker set search_path = '' as $$
  select v.id, v.version_no, v.title, v.content, v.epistemic_status, v.change_type, v.change_reason,
         v.supersedes_version_id, v.retracted, v.valid_from, v.valid_to, v.sys_from, v.sys_to, v.origin,
         v.proposal_id, v.source_id, v.source_deleted, v.redacted_at
  from public.memory_versions v
  where v.memory_id = p_memory_id
  order by v.sys_from, v.version_no
$$;

-- Links visible at (sys, valid), only between memories that are themselves visible then.
create function public.links_at(p_sys timestamptz default null, p_valid timestamptz default null)
returns table (
  link_id uuid, from_memory_id uuid, to_memory_id uuid, relation_type public.relation_type, reason text,
  classification public.link_classification, origin public.knowledge_origin, valid_from timestamptz, valid_to timestamptz
)
language sql stable security invoker set search_path = '' as $$
  with t as (select coalesce(p_sys, private.now()) as s, coalesce(p_valid, coalesce(p_sys, private.now())) as v),
  visible as (select k.memory_id from t, public.knowledge_at(t.s, t.v) k)
  select l.id, l.from_memory_id, l.to_memory_id, l.relation_type, l.reason, l.classification, l.origin, l.valid_from, l.valid_to
  from public.memory_links l, t
  where l.sys_period @> t.s and l.valid_period @> t.v
    and l.from_memory_id in (select memory_id from visible)
    and l.to_memory_id in (select memory_id from visible)
$$;

-- Bounded traversal: depth ≤ 2, ≤ 50 seeds, ≤ 200 results.
create function public.graph_neighbors(
  p_seeds uuid[],
  p_depth integer default 1,
  p_sys timestamptz default null,
  p_valid timestamptz default null,
  p_limit integer default 50
) returns table (
  memory_id uuid, depth integer, via_link_id uuid, from_memory_id uuid, relation_type public.relation_type, reason text
)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_depth integer := least(greatest(coalesce(p_depth, 1), 1), 2);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if p_seeds is null or cardinality(p_seeds) = 0 or cardinality(p_seeds) > 50 then
    raise exception 'between 1 and 50 seed memories are required' using errcode = '22023';
  end if;
  return query
  with recursive edges as (
    select * from public.links_at(p_sys, p_valid)
  ), walk as (
    select s.id as memory_id, 0 as depth, null::uuid as via_link_id, null::uuid as from_memory_id,
           null::public.relation_type as relation_type, null::text as reason
    from unnest(p_seeds) as s(id)
    union all
    select case when e.from_memory_id = w.memory_id then e.to_memory_id else e.from_memory_id end,
           w.depth + 1, e.link_id, w.memory_id, e.relation_type, e.reason
    from walk w
    join edges e on e.from_memory_id = w.memory_id or e.to_memory_id = w.memory_id
    where w.depth < v_depth
  )
  select d.memory_id, d.depth, d.via_link_id, d.from_memory_id, d.relation_type, d.reason
  from (select distinct on (w.memory_id) w.* from walk w order by w.memory_id, w.depth) d
  where d.depth > 0 and not d.memory_id = any (p_seeds)
  order by d.depth, d.memory_id
  limit v_limit;
end $$;

-- Evidence visible at system time `sys`: the evidence row, its citation and the cited
-- source/version must all have existed then (no leakage from the future).
create function public.evidence_for(
  p_version_id uuid default null,
  p_link_id uuid default null,
  p_sys timestamptz default null
) returns table (
  evidence_id uuid, cited_chunk_id uuid, cited_version_id uuid, source_id uuid, quote text,
  stance text, support_check public.support_check
)
language sql stable security invoker set search_path = '' as $$
  select e.id, e.cited_chunk_id, e.cited_version_id, c.source_id, e.quote, e.stance, e.support_check
  from public.evidence e
  left join public.source_chunks c on c.id = e.cited_chunk_id
  left join public.sources s on s.id = c.source_id
  left join public.memory_versions cv on cv.id = e.cited_version_id
  where (e.subject_version_id = p_version_id or e.subject_link_id = p_link_id)
    and e.sys_period @> coalesce(p_sys, private.now())
    and (e.cited_chunk_id is null or (s.ingested_at <= coalesce(p_sys, private.now()) and c.created_at <= coalesce(p_sys, private.now())))
    and (e.cited_version_id is null or (cv.sys_from <= coalesce(p_sys, private.now()) and cv.redacted_at is null))
$$;

-- ── Hybrid retrieval (lexical + optional vector, RRF), temporally filtered ──
create function public.search_knowledge(
  p_query text,
  p_embedding extensions.vector default null,
  p_sys timestamptz default null,
  p_valid timestamptz default null,
  p_limit integer default 10
) returns table (
  item_type text, item_id uuid, memory_id uuid, source_id uuid, title text, snippet text, score double precision
)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_sys timestamptz := coalesce(p_sys, private.now());
  v_valid timestamptz := coalesce(p_valid, v_sys);
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  v_q tsquery;
begin
  if p_query is null or char_length(p_query) > 1000 then
    raise exception 'query must be 1–1000 characters' using errcode = '22023';
  end if;
  v_q := websearch_to_tsquery('simple', p_query);
  return query
  with vis as (
    select v.id, v.memory_id, v.title, v.content, v.tsv, v.embedding
    from public.memory_versions v
    where v.sys_period @> v_sys and v.valid_period @> v_valid and not v.retracted and v.redacted_at is null
  ), chunks as (
    select c.id, c.source_id, s.title, c.content, c.tsv, c.embedding
    from public.source_chunks c join public.sources s on s.id = c.source_id
    where s.ingested_at <= v_sys and c.created_at <= v_sys
  ), ranked as (
    select 'version'::text as t, id, memory_id, null::uuid as source_id, title, content,
           row_number() over (order by ts_rank(tsv, v_q) desc) as rnk, 'lex' as how
      from vis where tsv @@ v_q
    union all
    select 'chunk', id, null, source_id, title, content,
           row_number() over (order by ts_rank(tsv, v_q) desc), 'lex'
      from chunks where tsv @@ v_q
    union all
    select 'version', id, memory_id, null, title, content,
           row_number() over (order by embedding operator(extensions.<=>) p_embedding), 'vec'
      from vis where p_embedding is not null and embedding is not null
    union all
    select 'chunk', id, null, source_id, title, content,
           row_number() over (order by embedding operator(extensions.<=>) p_embedding), 'vec'
      from chunks where p_embedding is not null and embedding is not null
  )
  select r.t, r.id, (array_agg(r.memory_id))[1], (array_agg(r.source_id))[1], (array_agg(r.title))[1],
         left((array_agg(r.content))[1], 400),
         sum(1.0 / (60 + r.rnk))::double precision as score
  from ranked r
  where r.rnk <= 50
  group by r.t, r.id
  order by score desc
  limit v_limit;
end $$;

-- ── Comparison ──────────────────────────────────────────────────────────────
create function public.compare_versions(p_before uuid, p_after uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'same_memory', a.memory_id = b.memory_id,
    'title_changed', a.title is distinct from b.title,
    'content_changed', a.content is distinct from b.content,
    'valid_changed', a.valid_period is distinct from b.valid_period,
    'epistemic_changed', a.epistemic_status is distinct from b.epistemic_status,
    'before', jsonb_build_object('version_id', a.id, 'version_no', a.version_no, 'title', a.title, 'content', a.content,
      'valid_from', a.valid_from, 'valid_to', a.valid_to, 'sys_from', a.sys_from, 'sys_to', a.sys_to, 'change_type', a.change_type),
    'after', jsonb_build_object('version_id', b.id, 'version_no', b.version_no, 'title', b.title, 'content', b.content,
      'valid_from', b.valid_from, 'valid_to', b.valid_to, 'sys_from', b.sys_from, 'sys_to', b.sys_to, 'change_type', b.change_type,
      'change_reason', b.change_reason))
  from public.memory_versions a, public.memory_versions b
  where a.id = p_before and b.id = p_after
$$;

-- Snapshot diff between two bitemporal points (e.g. "as recorded on t1" vs "now").
create function public.diff_snapshots(
  p_sys_a timestamptz, p_valid_a timestamptz, p_sys_b timestamptz default null, p_valid_b timestamptz default null
) returns table (memory_id uuid, change text, before_version_id uuid, after_version_id uuid)
language sql stable security invoker set search_path = '' as $$
  with a as (select * from public.knowledge_at(p_sys_a, p_valid_a)),
       b as (select * from public.knowledge_at(p_sys_b, p_valid_b))
  select coalesce(a.memory_id, b.memory_id),
         case when a.memory_id is null then 'added' when b.memory_id is null then 'removed' else 'changed' end,
         a.version_id, b.version_id
  from a full join b on a.memory_id = b.memory_id
  where a.memory_id is null or b.memory_id is null
     or a.title is distinct from b.title or a.content is distinct from b.content
$$;

-- ── Conflicts (detections — not authoritative knowledge) ────────────────────
create function public.flag_conflict(
  p_version_a uuid, p_version_b uuid, p_relation public.conflict_relation, p_explanation text,
  p_detected_by text default 'user'
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_id uuid;
begin
  if p_version_a = p_version_b then raise exception 'a version cannot conflict with itself' using errcode = '22023'; end if;
  insert into public.conflicts (user_id, version_a, version_b, relation, explanation, detected_by)
    values (v_uid, least(p_version_a, p_version_b), greatest(p_version_a, p_version_b), p_relation, p_explanation, p_detected_by)
    on conflict (version_a, version_b) do nothing
    returning id into v_id;
  if v_id is null then
    select c.id into v_id from public.conflicts c
      where c.version_a = least(p_version_a, p_version_b) and c.version_b = greatest(p_version_a, p_version_b);
  end if;
  return v_id;
end $$;

create function public.resolve_conflict(p_conflict_id uuid, p_status public.conflict_status, p_resolution text default null)
returns void
language plpgsql security invoker set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if p_status = 'open' then raise exception 'resolve to resolved or dismissed' using errcode = '22023'; end if;
  update public.conflicts set status = p_status, resolution = p_resolution
    where id = p_conflict_id and user_id = v_uid;
  if not found then raise exception 'conflict not found' using errcode = 'P0002'; end if;
end $$;
