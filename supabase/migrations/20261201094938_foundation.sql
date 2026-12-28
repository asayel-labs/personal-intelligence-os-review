-- 0100 · Foundation: extensions, private schema, system clock, enums.
-- Conventions:
--   * All timestamps are timestamptz (UTC). All intervals are half-open [from, to); NULL "to" = unbounded.
--   * Valid time  = when something was true in the world  (valid_from, valid_to)
--   * System time = when the brain believed/recorded it   (sys_from, sys_to)
--   * Functions use `set search_path = ''` and fully-qualified names.

create schema if not exists extensions;
create extension if not exists vector with schema extensions;
create extension if not exists btree_gist with schema extensions;

-- Internal helpers live in `private`, which PostgREST does not expose.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

-- ── System clock ────────────────────────────────────────────────────────────
-- System time is always taken from private.now(). In production private.clock is
-- empty, so it is clock_timestamp(). Tests and the synthetic demo seed may freeze
-- it (only the table owner can write it) to get deterministic, backdated history
-- through the normal code paths — clients can never choose their own system time.
create table private.clock (
  singleton boolean primary key default true check (singleton),
  frozen_at timestamptz not null
);
revoke all on private.clock from public, anon, authenticated, service_role;
grant select on private.clock to authenticated, service_role;

create function private.now() returns timestamptz
language sql volatile set search_path = '' as $$
  select coalesce((select c.frozen_at from private.clock c), clock_timestamp())
$$;
revoke all on function private.now() from public, anon;
grant execute on function private.now() to authenticated, service_role;

-- ── Enums ───────────────────────────────────────────────────────────────────
create type public.memory_kind as enum (
  'person', 'project', 'skill', 'goal', 'decision', 'idea', 'document', 'fact', 'belief', 'plan', 'memory'
);
create type public.epistemic_status as enum ('fact', 'belief', 'plan', 'decision', 'assumption', 'question');
-- create: first version · update: the world changed · correct: the record was wrong ·
-- retract: withdrawn (tombstone) · merge: merged into another memory ·
-- carry: system re-assertion of unchanged content for a trimmed valid period.
create type public.change_type as enum ('create', 'update', 'correct', 'retract', 'merge', 'carry');
create type public.memory_status as enum ('active', 'merged');
create type public.relation_type as enum (
  'relates_to', 'supports', 'contradicts', 'depends_on', 'part_of', 'involves', 'requires_skill',
  'advances_goal', 'decided_by', 'derived_from', 'inspired_by', 'supersedes', 'merged_into'
);
create type public.link_classification as enum ('user', 'extracted', 'inferred');
create type public.knowledge_origin as enum ('user', 'onboarding', 'inbox', 'dream', 'serendipity', 'council', 'assistant');
create type public.source_kind as enum ('note', 'upload', 'chat', 'council');
create type public.proposal_type as enum ('memory', 'version', 'retraction', 'link', 'merge', 'conflict_resolution', 'decision');
create type public.proposal_status as enum ('pending', 'approved', 'rejected');
create type public.conflict_relation as enum ('contradicts', 'duplicates', 'refines');
create type public.conflict_status as enum ('open', 'resolved', 'dismissed');
create type public.support_check as enum ('unchecked', 'supports', 'partial', 'does_not_support');
create type public.advisor as enum ('system', 'strategic', 'technical', 'critical', 'creative', 'chair');
