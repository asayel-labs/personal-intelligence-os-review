-- Arabic-aware keyword search.
-- The stored text is never changed: only the search index (generated tsvector columns) and the
-- query are normalised, with the same IMMUTABLE function on both sides:
--   · diacritics (tashkeel), superscript alef and tatweel removed
--   · alef forms أ إ آ ٱ → ا · ى → ي · ة → ه · Arabic-Indic digits → 0-9
--   · a leading definite article or attached prefix (ال، وال، بال، كال، فال، لل) is dropped from
--     words of at least two more letters, so «المشروع» / «مشروع» / «بالمشروع» match each other.
-- The 'simple' configuration is kept (no stemming of English); generated columns are dropped and
-- re-added (portable to PostgreSQL 16 and 17), which rebuilds the index from the original text.

create function private.ar_search_norm(t text) returns text
language sql immutable strict parallel safe set search_path = '' as $$
  select regexp_replace(
           translate(
             regexp_replace(t, '[ً-ٰٟـ]', '', 'g'),
             'أإآٱىة٠١٢٣٤٥٦٧٨٩',
             'اااايه0123456789'),
           '(^|[^ء-ي])(وال|بال|كال|فال|لل|ال)([ء-ي]{2,})', '\1\3', 'g')
$$;
revoke all on function private.ar_search_norm(text) from public, anon;
-- Generated columns evaluate the function as the writing user; it is pure and reads nothing.
grant execute on function private.ar_search_norm(text) to authenticated, service_role;

drop index if exists public.memory_versions_tsv;
alter table public.memory_versions drop column tsv;
alter table public.memory_versions add column tsv tsvector
  generated always as (to_tsvector('simple', private.ar_search_norm(coalesce(title, '') || ' ' || coalesce(content, '')))) stored;
create index memory_versions_tsv on public.memory_versions using gin (tsv);

drop index if exists public.source_chunks_tsv;
alter table public.source_chunks drop column tsv;
alter table public.source_chunks add column tsv tsvector
  generated always as (to_tsvector('simple', private.ar_search_norm(content))) stored;
create index source_chunks_tsv on public.source_chunks using gin (tsv);

-- Query side: the same normalisation (only this line differs from migration 0400).
create or replace function public.search_knowledge(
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
  v_q := websearch_to_tsquery('simple', private.ar_search_norm(p_query));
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
