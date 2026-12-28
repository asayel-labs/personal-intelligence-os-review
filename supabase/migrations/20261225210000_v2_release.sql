-- Three corrections found before release. Functions only; no table and no row changes.

-- ── A reading that is running obeys what the owner decides meanwhile ────────
-- The connection row is read and held with each stored original: once the owner closes a stream to AI, nothing more
-- can arrive through it as open, and once it is disconnected nothing more arrives at all.
create or replace function private.guard_sources() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare c record;
begin
  if tg_op = 'INSERT' then
    new.ingested_at := private.now();
    new.trust := 'untrusted';
    if new.connection_id is not null then
      select x.status, x.ai_access into c from public.connections x where x.id = new.connection_id for share;
      if c.status = 'disconnected' then raise exception 'the account was disconnected' using errcode = '55000'; end if;
      if c.ai_access is distinct from 'allowed' then new.ai_access := 'private'; end if;
    end if;
    return new;
  end if;
  if (to_jsonb(old) - array['storage_path', 'ai_access', 'connection_id']) is distinct from (to_jsonb(new) - array['storage_path', 'ai_access', 'connection_id'])
     or (new.connection_id is not null and new.connection_id is distinct from old.connection_id)
     or (old.storage_path is not null and new.storage_path is distinct from old.storage_path) then
    raise exception 'sources are immutable (storage_path may be set once)' using errcode = '42501';
  end if;
  return new;
end $$;

-- ── An earlier version keeps its evidence after the item changes ───────────
create or replace function public.evidence_for(
  p_version_id uuid default null,
  p_link_id uuid default null,
  p_sys timestamptz default null
) returns table (
  evidence_id uuid, cited_chunk_id uuid, cited_version_id uuid, source_id uuid, quote text,
  stance text, support_check public.support_check
)
language sql stable security invoker set search_path = '' as $$
  -- When an item changes, its earlier version is written again with an end date ('carry'). It says the same thing,
  -- so what supports it is the evidence of the version it repeats.
  with recursive line(id, parent, type, n) as (
    select v.id, v.supersedes_version_id, v.change_type, 0 from public.memory_versions v where v.id = p_version_id
    union all
    select p.id, p.supersedes_version_id, p.change_type, l.n + 1 from public.memory_versions p join line l on p.id = l.parent
    where l.type = 'carry' and l.n < 50
  )
  select e.id, e.cited_chunk_id, e.cited_version_id, c.source_id, e.quote, e.stance, e.support_check
  from public.evidence e
  left join public.source_chunks c on c.id = e.cited_chunk_id
  left join public.sources s on s.id = c.source_id
  left join public.memory_versions cv on cv.id = e.cited_version_id
  where (e.subject_version_id in (select id from line) or e.subject_link_id = p_link_id)
    and e.sys_period @> coalesce(p_sys, private.now())
    and (e.cited_chunk_id is null or (s.ingested_at <= coalesce(p_sys, private.now()) and c.created_at <= coalesce(p_sys, private.now())))
    and (e.cited_version_id is null or (cv.sys_from <= coalesce(p_sys, private.now()) and cv.redacted_at is null))
$$;

-- ── Search for outside tools: other forms of a word, and the titles beside them ──
drop function public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer);
create function public.mcp_search(p_token_hash text, p_resource text, p_query text, p_kinds public.memory_kind[] default null, p_about_owner public.memory_kind[] default null, p_sys timestamptz default null, p_valid timestamptz default null, p_limit integer default 10, p_forms text[] default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.mcp_grants := private.mcp_grant(p_token_hash, p_resource);
  v_sys timestamptz := coalesce(p_sys, private.now());
  v_valid timestamptz := coalesce(p_valid, v_sys);
  v_q tsquery; v_near tsquery; v_out jsonb; v_more jsonb; v_ids uuid[]; v_more_ids uuid[]; v_rest integer;
begin
  if g.id is null then return '{"error": "unauthorized"}'; end if;
  if private.mcp_over_limit(g.id) then return '{"error": "limited"}'; end if;
  if (p_sys is not null or p_valid is not null) and not 'history:read' = any (g.scopes) then
    perform private.mcp_log(g, 'search', 'scope', null);
    return '{"error": "scope"}';
  end if;
  if p_query is null or char_length(p_query) > 1000 then raise exception 'query must be 1–1000 characters' using errcode = '22023'; end if;
  if cardinality(p_forms) > 300 or exists (select 1 from unnest(p_forms) f where f is null or f !~ '^[[:alnum:]]{3,40}$') then
    raise exception 'invalid word forms' using errcode = '22023';
  end if;
  v_q := websearch_to_tsquery('simple', private.ar_search_norm(p_query));
  -- Beginnings of words: letters and digits only (checked above), so nothing here can be an operator.
  v_near := to_tsquery('simple', coalesce((select string_agg(f || ':*', ' | ') from unnest(p_forms) f), ''));
  with vis as materialized (
    select v, v.memory_id, v.title, v.valid_from, m.kind, v.tsv @@ v_q or v.tsv @@ v_near as said,
      -- The very word counts twice, another form of it once; a kind the question names weighs as much as one word.
      2 * ts_rank(v.tsv, v_q) + ts_rank(v.tsv, v_near) + case when m.kind = any (p_about_owner) then 0.12 / array_position(p_about_owner, m.kind) else 0 end as score
    from private.mcp_visible(g.user_id, v_sys, v_valid) v join public.memories m on m.id = v.memory_id
    where p_kinds is null or m.kind = any (p_kinds)
  ), top as (
    select *, row_number() over (order by score desc, valid_from desc, memory_id) as n from vis
    where said or kind = any (p_about_owner)
    order by n limit least(greatest(coalesce(p_limit, 10), 1), 20)
  ), rest as (
    select *, row_number() over (order by valid_from desc, memory_id) as n, count(*) over () as total from vis
    where memory_id not in (select t.memory_id from top t)
    order by n limit 40
  )
  select (select coalesce(jsonb_agg(private.mcp_item(t.v) || jsonb_build_object('snippet', left((t.v).content, 300)) order by t.n), '[]') from top t),
         (select array_agg(t.memory_id order by t.n) from top t),
         (select jsonb_agg(jsonb_build_object('id', r.memory_id, 'kind', r.kind, 'title', r.title) order by r.n) from rest r),
         (select array_agg(r.memory_id order by r.n) from rest r), (select max(r.total) from rest r)
    into v_out, v_ids, v_more, v_more_ids, v_rest;
  -- Words are a weak sign of meaning, so the titles of other shared items come along for the tool to judge. All of
  -- them were shared with it already, and the log names them like any other item it received.
  if v_more is null then
    perform private.mcp_log(g, 'search', case when v_ids is null then 'empty' else 'ok' end, v_ids);
    return jsonb_build_object('results', v_out);
  end if;
  perform private.mcp_log(g, 'search', case when v_ids is null then 'empty' else 'ok' end, v_ids || v_more_ids);
  return jsonb_build_object('results', v_out, 'more', v_more, 'more_total', v_rest);
end $$;
revoke all on function public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer, text[]) from public, anon, authenticated, service_role;
grant execute on function public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer, text[]) to anon;
