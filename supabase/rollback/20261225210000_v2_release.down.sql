-- Rollback of 20261225210000_v2_release: the functions as V1 and the later migrations created them.
create or replace function private.guard_sources() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.ingested_at := private.now();
    new.trust := 'untrusted';
    return new;
  end if;
  if (to_jsonb(old) - array['storage_path', 'ai_access', 'connection_id']) is distinct from (to_jsonb(new) - array['storage_path', 'ai_access', 'connection_id'])
     or (new.connection_id is not null and new.connection_id is distinct from old.connection_id)
     or (old.storage_path is not null and new.storage_path is distinct from old.storage_path) then
    raise exception 'sources are immutable (storage_path may be set once)' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.evidence_for(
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

drop function public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer, text[]);
create function public.mcp_search(p_token_hash text, p_resource text, p_query text, p_kinds public.memory_kind[] default null, p_about_owner public.memory_kind[] default null, p_sys timestamptz default null, p_valid timestamptz default null, p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.mcp_grants := private.mcp_grant(p_token_hash, p_resource);
  v_sys timestamptz := coalesce(p_sys, private.now());
  v_valid timestamptz := coalesce(p_valid, v_sys);
  v_q tsquery; v_out jsonb; v_ids uuid[];
begin
  if g.id is null then return '{"error": "unauthorized"}'; end if;
  if private.mcp_over_limit(g.id) then return '{"error": "limited"}'; end if;
  if (p_sys is not null or p_valid is not null) and not 'history:read' = any (g.scopes) then
    perform private.mcp_log(g, 'search', 'scope', null);
    return '{"error": "scope"}';
  end if;
  if p_query is null or char_length(p_query) > 1000 then raise exception 'query must be 1–1000 characters' using errcode = '22023'; end if;
  v_q := websearch_to_tsquery('simple', private.ar_search_norm(p_query));
  with hit as (
    select v, v.memory_id, ts_rank(v.tsv, v_q) as rank, v.tsv @@ v_q as said, coalesce(array_position(p_about_owner, m.kind), 99) as place, v.valid_from
    from private.mcp_visible(g.user_id, v_sys, v_valid) v join public.memories m on m.id = v.memory_id
    where (v.tsv @@ v_q or m.kind = any (p_about_owner)) and (p_kinds is null or m.kind = any (p_kinds))
  ), top as (
    select *, row_number() over (order by said desc, rank desc, place, valid_from desc, memory_id) as n from hit
    order by n limit least(greatest(coalesce(p_limit, 10), 1), 20)
  )
  select coalesce(jsonb_agg(private.mcp_item(t.v) || jsonb_build_object('snippet', left((t.v).content, 300)) order by t.n), '[]'), array_agg(t.memory_id order by t.n)
    into v_out, v_ids from top t;
  perform private.mcp_log(g, 'search', case when v_ids is null then 'empty' else 'ok' end, v_ids);
  return jsonb_build_object('results', v_out);
end $$;
revoke all on function public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer) from public, anon, authenticated, service_role;
grant execute on function public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer) to anon;
