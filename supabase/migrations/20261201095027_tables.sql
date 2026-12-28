-- 0200 · Tables.
-- Ownership: every table has user_id NOT NULL → auth.users ON DELETE CASCADE (account deletion
-- removes everything). Every child references its parent through (id, user_id), so a row can
-- never point at another user's row — even from a privileged code path (cross-owner FK protection).

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 120),
  locale text not null default 'ar' check (locale in ('ar', 'en')),
  is_demo boolean not null default false,
  onboarding_state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default private.now()
);

-- ── Sources (user-submitted originals, stored without approval) ─────
create table public.sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind public.source_kind not null,
  title text not null check (char_length(title) between 1 and 300),
  mime text check (mime in ('text/plain', 'text/markdown', 'application/pdf')),
  storage_path text,
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size integer check (byte_size between 0 and 20971520),
  trust text not null default 'untrusted' check (trust = 'untrusted'),
  ingested_at timestamptz not null default private.now(),
  unique (id, user_id),
  unique (user_id, sha256)
);

create table public.source_chunks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source_id uuid not null,
  idx integer not null check (idx >= 0),
  content text not null check (char_length(content) between 1 and 20000),
  char_start integer not null check (char_start >= 0),
  char_end integer not null,
  embedding extensions.vector(1536),
  tsv tsvector generated always as (to_tsvector('simple', content)) stored,
  created_at timestamptz not null default private.now(),
  check (char_end > char_start),
  unique (id, user_id),
  unique (source_id, idx),
  foreign key (source_id, user_id) references public.sources (id, user_id) on delete cascade
);

-- ── Memories: stable identity; all content lives in versions ────────────────
create table public.memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind public.memory_kind not null,
  status public.memory_status not null default 'active',
  merged_into_id uuid,
  created_at timestamptz not null default private.now(),
  unique (id, user_id),
  check (merged_into_id is distinct from id),
  check (merged_into_id is null or status = 'merged'),
  foreign key (merged_into_id, user_id) references public.memories (id, user_id) on delete set null (merged_into_id)
);

-- ── Memory versions: append-only, bitemporal ─────────────────────────────────
create table public.memory_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  memory_id uuid not null,
  version_no integer not null,
  title text check (char_length(title) <= 300),
  content text check (char_length(content) <= 20000),
  summary text check (char_length(summary) <= 2000),
  epistemic_status public.epistemic_status not null default 'fact',
  change_type public.change_type not null,
  change_reason text check (char_length(change_reason) <= 1000),
  supersedes_version_id uuid,
  retracted boolean not null default false,
  -- valid time (world)
  valid_from timestamptz not null,
  valid_to timestamptz,
  -- system time (brain) — always set by the guard trigger from private.now()
  sys_from timestamptz not null default private.now(),
  sys_to timestamptz,
  valid_period tstzrange generated always as (tstzrange(valid_from, valid_to, '[)')) stored,
  sys_period tstzrange generated always as (tstzrange(sys_from, sys_to, '[)')) stored,
  -- provenance
  origin public.knowledge_origin not null default 'user',
  proposal_id uuid,
  source_id uuid,
  source_deleted boolean not null default false,
  -- derived
  embedding extensions.vector(1536),
  tsv tsvector generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(content, ''))) stored,
  redacted_at timestamptz,
  unique (id, user_id),
  unique (memory_id, version_no),
  check (isfinite(valid_from)),
  check (valid_to is null or (isfinite(valid_to) and valid_to > valid_from)),
  check (sys_to is null or sys_to > sys_from),
  check (retracted or redacted_at is not null or (title is not null and content is not null)),
  check (redacted_at is null or (title is null and content is null and summary is null and embedding is null)),
  check (retracted = (change_type in ('retract', 'merge') or (change_type = 'carry' and content is null and redacted_at is null))),
  foreign key (memory_id, user_id) references public.memories (id, user_id) on delete cascade,
  -- same memory only → deleted together; cascade avoids a SET NULL update hitting the append-only guard
  foreign key (supersedes_version_id, user_id) references public.memory_versions (id, user_id) on delete cascade,
  foreign key (source_id, user_id) references public.sources (id, user_id) on delete set null (source_id),
  -- THE bitemporal invariant: for one memory, no two versions may overlap in both valid
  -- time and system time. (Replaces the Phase-01 "one current version" idea, which would
  -- have forbidden several current versions covering different valid periods.)
  constraint memory_versions_no_bitemporal_overlap
    exclude using gist (memory_id with =, valid_period with &&, sys_period with &&)
);

-- ── Knowledge graph: typed, explained, bitemporal links ──────────────────────
create table public.memory_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  from_memory_id uuid not null,
  to_memory_id uuid not null,
  relation_type public.relation_type not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 1000),
  classification public.link_classification not null default 'user',
  origin public.knowledge_origin not null default 'user',
  proposal_id uuid,
  valid_from timestamptz not null,
  valid_to timestamptz,
  sys_from timestamptz not null default private.now(),
  sys_to timestamptz,
  valid_period tstzrange generated always as (tstzrange(valid_from, valid_to, '[)')) stored,
  sys_period tstzrange generated always as (tstzrange(sys_from, sys_to, '[)')) stored,
  unique (id, user_id),
  check (from_memory_id <> to_memory_id),
  check (isfinite(valid_from)),
  check (valid_to is null or (isfinite(valid_to) and valid_to > valid_from)),
  check (sys_to is null or sys_to > sys_from),
  foreign key (from_memory_id, user_id) references public.memories (id, user_id) on delete cascade,
  foreign key (to_memory_id, user_id) references public.memories (id, user_id) on delete cascade,
  constraint memory_links_no_bitemporal_duplicate
    exclude using gist (from_memory_id with =, to_memory_id with =, relation_type with =, valid_period with &&, sys_period with &&)
);

-- ── Conversations, council, dream (derived outputs) ─────────────────────────
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text check (char_length(title) <= 200),
  as_of_sys timestamptz,
  as_of_valid timestamptz,
  created_at timestamptz not null default private.now(),
  unique (id, user_id)
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  conversation_id uuid not null,
  role text not null check (role in ('user', 'assistant')),
  content text check (char_length(content) <= 40000),
  claims jsonb,
  retrieval jsonb,
  created_at timestamptz not null default private.now(),
  redacted_at timestamptz,
  unique (id, user_id),
  check (redacted_at is not null or content is not null),
  foreign key (conversation_id, user_id) references public.conversations (id, user_id) on delete cascade
);

create table public.council_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  question text not null check (char_length(question) between 1 and 2000),
  frame text,
  evidence_snapshot jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'running', 'awaiting_decision', 'decided', 'aborted')),
  token_budget integer not null default 60000 check (token_budget between 1000 and 200000),
  tokens_used integer not null default 0 check (tokens_used >= 0),
  decision_memory_id uuid,
  created_at timestamptz not null default private.now(),
  decided_at timestamptz,
  unique (id, user_id),
  foreign key (decision_memory_id, user_id) references public.memories (id, user_id) on delete set null (decision_memory_id)
);

create table public.council_turns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  session_id uuid not null,
  step smallint not null check (step between 1 and 6),
  advisor public.advisor not null,
  content jsonb not null,
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  created_at timestamptz not null default private.now(),
  unique (id, user_id),
  foreign key (session_id, user_id) references public.council_sessions (id, user_id) on delete cascade
);

create table public.dream_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  status text not null default 'running' check (status in ('running', 'done', 'failed', 'aborted')),
  -- ids and counts only, never content (so deletion cannot leave copies here)
  stats jsonb not null default '{}'::jsonb,
  tokens_used integer not null default 0 check (tokens_used >= 0),
  created_at timestamptz not null default private.now(),
  finished_at timestamptz,
  unique (id, user_id)
);

-- ── Proposals & review batches ───────────────────────────────
create table public.review_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  origin public.knowledge_origin not null,
  source_id uuid,
  title text check (char_length(title) <= 300),
  created_at timestamptz not null default private.now(),
  unique (id, user_id),
  foreign key (source_id, user_id) references public.sources (id, user_id) on delete set null (source_id)
);

create table public.proposals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  batch_id uuid,
  type public.proposal_type not null,
  payload jsonb not null,
  edited_payload jsonb,
  rationale text check (char_length(rationale) <= 2000),
  origin public.knowledge_origin not null,
  source_id uuid,
  status public.proposal_status not null default 'pending',
  applied jsonb,
  created_at timestamptz not null default private.now(),
  decided_at timestamptz,
  redacted_at timestamptz,
  unique (id, user_id),
  check ((status = 'pending') = (decided_at is null)),
  check (status <> 'approved' or applied is not null),
  check (origin <> 'user'),
  foreign key (batch_id, user_id) references public.review_batches (id, user_id) on delete set null (batch_id),
  foreign key (source_id, user_id) references public.sources (id, user_id) on delete set null (source_id)
);

alter table public.memory_versions
  add foreign key (proposal_id, user_id) references public.proposals (id, user_id) on delete set null (proposal_id);
alter table public.memory_links
  add foreign key (proposal_id, user_id) references public.proposals (id, user_id) on delete set null (proposal_id);

-- ── Evidence: one subject, one citation, both same-owner FKs ────────────────
create table public.evidence (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  subject_version_id uuid,
  subject_link_id uuid,
  subject_message_id uuid,
  subject_turn_id uuid,
  subject_proposal_id uuid,
  cited_chunk_id uuid,
  cited_version_id uuid,
  quote text check (char_length(quote) <= 2000),
  stance text not null default 'supports' check (stance in ('supports', 'contradicts')),
  support_check public.support_check not null default 'unchecked',
  sys_from timestamptz not null default private.now(),
  sys_to timestamptz,
  sys_period tstzrange generated always as (tstzrange(sys_from, sys_to, '[)')) stored,
  unique (id, user_id),
  check (num_nonnulls(subject_version_id, subject_link_id, subject_message_id, subject_turn_id, subject_proposal_id) = 1),
  check (num_nonnulls(cited_chunk_id, cited_version_id) = 1),
  check (sys_to is null or sys_to > sys_from),
  foreign key (subject_version_id, user_id) references public.memory_versions (id, user_id) on delete cascade,
  foreign key (subject_link_id, user_id) references public.memory_links (id, user_id) on delete cascade,
  foreign key (subject_message_id, user_id) references public.messages (id, user_id) on delete cascade,
  foreign key (subject_turn_id, user_id) references public.council_turns (id, user_id) on delete cascade,
  foreign key (subject_proposal_id, user_id) references public.proposals (id, user_id) on delete cascade,
  foreign key (cited_chunk_id, user_id) references public.source_chunks (id, user_id) on delete cascade,
  foreign key (cited_version_id, user_id) references public.memory_versions (id, user_id) on delete cascade
);

create table public.conflicts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  version_a uuid not null,
  version_b uuid not null,
  relation public.conflict_relation not null,
  explanation text check (char_length(explanation) <= 2000),
  detected_by text not null check (detected_by in ('on_write', 'dream', 'user')),
  status public.conflict_status not null default 'open',
  resolution text check (char_length(resolution) <= 1000),
  created_at timestamptz not null default private.now(),
  resolved_at timestamptz,
  unique (id, user_id),
  check (version_a < version_b), -- normalized order → one row per pair
  unique (version_a, version_b),
  check ((status = 'open') = (resolved_at is null)),
  foreign key (version_a, user_id) references public.memory_versions (id, user_id) on delete cascade,
  foreign key (version_b, user_id) references public.memory_versions (id, user_id) on delete cascade
);

-- ── Usage & audit ───────────────────────────────────────────────────────────
create table public.usage_events (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('embedding', 'extraction', 'assistant', 'council', 'dream', 'support_check')),
  model text check (char_length(model) <= 100),
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  latency_ms integer check (latency_ms >= 0),
  created_at timestamptz not null default private.now()
);

-- ids and actions only — never titles, content or quotes.
create table public.audit_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null,
  target_type text not null,
  target_id uuid,
  created_at timestamptz not null default private.now()
);

-- ── Indexes ─────────────────────────────────────────────────────────────────
create index memory_versions_user_sys on public.memory_versions (user_id, sys_from);
create index memory_versions_current on public.memory_versions (user_id, memory_id) where sys_to is null;
create index memory_versions_tsv on public.memory_versions using gin (tsv);
create index memory_versions_embedding on public.memory_versions using hnsw (embedding extensions.vector_cosine_ops);
create index memory_versions_source on public.memory_versions (source_id) where source_id is not null;
create index memory_links_from on public.memory_links (user_id, from_memory_id) where sys_to is null;
create index memory_links_to on public.memory_links (user_id, to_memory_id) where sys_to is null;
create index source_chunks_tsv on public.source_chunks using gin (tsv);
create index source_chunks_embedding on public.source_chunks using hnsw (embedding extensions.vector_cosine_ops);
create index evidence_cited_chunk on public.evidence (cited_chunk_id) where cited_chunk_id is not null;
create index evidence_cited_version on public.evidence (cited_version_id) where cited_version_id is not null;
create index evidence_subject_version on public.evidence (subject_version_id) where subject_version_id is not null;
create index proposals_batch on public.proposals (user_id, batch_id, status);
create index proposals_source on public.proposals (source_id) where source_id is not null;
create index conflicts_open on public.conflicts (user_id) where status = 'open';
create index messages_conversation on public.messages (conversation_id, created_at);
create index usage_events_window on public.usage_events (user_id, kind, created_at);
create index audit_log_user on public.audit_log (user_id, created_at);
