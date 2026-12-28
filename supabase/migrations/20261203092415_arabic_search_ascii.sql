-- The text of ar_search_norm sent to the remote database in 20261203092152 had two
-- combining characters swapped in transit (U+065F / U+0670), widening the removed range to
-- U+064B–U+0670, which also removed Arabic-Indic digits from the search index instead of mapping
-- them to 0–9. Stored text was never affected. This re-creates the function with ASCII-only source
-- (\uXXXX escapes), so its bytes cannot be reordered, and rebuilds both generated tsv columns.
-- The function's behaviour equals the one intended in 20261203092152 (checked locally on a corpus).
create or replace function private.ar_search_norm(t text) returns text
language sql immutable strict parallel safe set search_path = '' as $$
  select regexp_replace(
           translate(
             regexp_replace(t, '[\u064B-\u065F\u0670\u0640]', '', 'g'),
             E'\u0623\u0625\u0622\u0671\u0649\u0629\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669',
             E'\u0627\u0627\u0627\u0627\u064A\u0647' || '0123456789'),
           '(^|[^\u0621-\u064A])(\u0648\u0627\u0644|\u0628\u0627\u0644|\u0643\u0627\u0644|\u0641\u0627\u0644|\u0644\u0644|\u0627\u0644)([\u0621-\u064A]{2,})',
           '\1\3', 'g')
$$;

-- Generated columns are not recomputed when their function changes: rebuild them (as in 092152).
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
