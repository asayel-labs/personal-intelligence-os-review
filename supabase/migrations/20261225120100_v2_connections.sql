-- Connected Brain («روافد المعرفة»).
-- Additive: four tables the owner reads under RLS, one secrets table outside the API schema, a few
-- narrow functions, and three columns on public.sources. No existing row is rewritten.
-- Nothing here holds the text of an external item: items keep ids and hashes; words live only in
-- sources, proposals and versions, which existing deletion and redaction already cover.

-- ── Connections ─────────────────────────────────────────────────────────────
create table public.connections (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('github', 'google_calendar', 'google_drive')),
  account_id text not null check (char_length(account_id) between 1 and 320),
  account_label text not null check (char_length(account_label) between 1 and 320),
  scopes text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'paused', 'needs_reauth', 'disconnected')),
  -- Same rule for imported material: private until the owner allows AI processing.
  ai_access text not null default 'private' check (ai_access in ('allowed', 'private')),
  retry_at timestamptz,
  last_synced_at timestamptz,
  last_error text check (last_error ~ '^[a-z_]{1,40}$'),
  created_at timestamptz not null default private.now(),
  connected_at timestamptz not null default private.now(),
  unique (id, user_id),
  unique (user_id, provider, account_id)
);

-- Encrypted tokens. In the private schema: not reachable through the API at all, whatever the grants.
create table private.connection_secrets (
  connection_id uuid primary key references public.connections (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  ciphertext text not null check (char_length(ciphertext) between 20 and 20000),
  key_version text not null check (key_version ~ '^[A-Za-z0-9_-]{1,20}$'),
  version integer not null default 1,
  refresh_until timestamptz,
  updated_at timestamptz not null default private.now()
);
alter table private.connection_secrets enable row level security;
revoke all on private.connection_secrets from public, anon, authenticated;

-- What the owner chose to follow: a repository, a calendar, a file. Each keeps its own cursor.
create table public.connection_resources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  connection_id uuid not null,
  external_id text not null check (char_length(external_id) between 1 and 400),
  name text not null check (char_length(name) between 1 and 400),
  url text check (url ~ '^https?://' and char_length(url) <= 1000),
  cursor jsonb not null default '{}'::jsonb check (jsonb_typeof(cursor) = 'object' and pg_column_size(cursor) <= 8192),
  last_synced_at timestamptz,
  last_error text check (last_error ~ '^[a-z_]{1,40}$'),
  gone_at timestamptz,
  created_at timestamptz not null default private.now(),
  unique (id, user_id),
  unique (connection_id, external_id),
  foreign key (connection_id, user_id) references public.connections (id, user_id) on delete cascade
);
create index connection_resources_connection on public.connection_resources (connection_id);

-- One external statement (a repository, a milestone, an event, a sentence of a document) and what became of it.
create table public.external_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  connection_id uuid not null,
  resource_id uuid not null,
  external_id text not null check (char_length(external_id) between 1 and 600),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  source_id uuid,
  proposal_id uuid,
  memory_id uuid,
  first_seen_at timestamptz not null default private.now(),
  changed_at timestamptz not null default private.now(),
  gone_at timestamptz,
  unique (id, user_id),
  unique (connection_id, external_id),
  foreign key (connection_id, user_id) references public.connections (id, user_id) on delete cascade,
  foreign key (resource_id, user_id) references public.connection_resources (id, user_id) on delete cascade,
  foreign key (source_id, user_id) references public.sources (id, user_id) on delete set null (source_id),
  foreign key (proposal_id, user_id) references public.proposals (id, user_id) on delete set null (proposal_id),
  foreign key (memory_id, user_id) references public.memories (id, user_id) on delete set null (memory_id)
);
create index external_items_resource on public.external_items (resource_id);
create index external_items_source on public.external_items (source_id) where source_id is not null;
create index external_items_proposal on public.external_items (proposal_id) where proposal_id is not null;
create index external_items_memory on public.external_items (memory_id) where memory_id is not null;

-- The log of operations: counts and stable codes only.
create table public.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  connection_id uuid not null,
  trigger text not null check (trigger in ('manual', 'auto', 'resume')),
  status text not null default 'running' check (status in ('running', 'done', 'partial', 'failed')),
  counts jsonb not null default '{}'::jsonb check (jsonb_typeof(counts) = 'object' and pg_column_size(counts) <= 2048),
  error_code text check (error_code ~ '^[a-z_]{1,40}$'),
  batch_id uuid,
  started_at timestamptz not null default private.now(),
  finished_at timestamptz,
  unique (id, user_id),
  check ((status = 'running') = (finished_at is null)),
  foreign key (connection_id, user_id) references public.connections (id, user_id) on delete cascade,
  foreign key (batch_id, user_id) references public.review_batches (id, user_id) on delete set null (batch_id)
);
create unique index sync_runs_one_running on public.sync_runs (connection_id) where status = 'running';
create index sync_runs_recent on public.sync_runs (connection_id, started_at desc);
create index sync_runs_batch on public.sync_runs (batch_id) where batch_id is not null;

-- ── RLS and grants ──────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['connections', 'connection_resources', 'external_items', 'sync_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy owner_select on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check (user_id = (select auth.uid()))', t);
    execute format('create policy owner_update on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using (user_id = (select auth.uid()))', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
-- Connections are created, reconnected and disconnected only by the functions below.
grant update (status, ai_access) on public.connections to authenticated;
grant delete on public.connections to authenticated;
grant insert (user_id, connection_id, external_id, name, url) on public.connection_resources to authenticated;
grant update (name, url, cursor, last_synced_at, last_error, gone_at) on public.connection_resources to authenticated;
grant delete on public.connection_resources to authenticated;
grant insert (user_id, connection_id, resource_id, external_id, fingerprint, source_id, proposal_id, memory_id) on public.external_items to authenticated;
grant update (resource_id, fingerprint, source_id, proposal_id, memory_id, changed_at, gone_at) on public.external_items to authenticated;

-- The API role may pause, resume or ask for a new sign-in. It can never revive a disconnected account.
create function private.guard_connections() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.user_id, new.provider, new.account_id) is distinct from (old.id, old.user_id, old.provider, old.account_id) then
    raise exception 'a connection keeps its account' using errcode = '42501';
  end if;
  if current_user = 'authenticated' and new.status is distinct from old.status and not (
       (old.status = 'active' and new.status in ('paused', 'needs_reauth'))
    or (old.status = 'paused' and new.status in ('active', 'needs_reauth'))) then
    raise exception 'this change of state needs a new authorization' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before update on public.connections for each row execute function private.guard_connections();
create trigger audit after insert or delete on public.connections for each row execute function private.audit();

-- ── Narrow functions over the secrets ───────────────────────────────────────
-- SECURITY DEFINER — justification: the secrets table is outside the API schema and has no client
-- grants, and the app has no service-role key. Each function requires a signed-in user and touches
-- only rows of auth.uid(). They exchange ciphertext only: the key lives in the server environment, so
-- even the owner's own session token cannot turn the result into a usable token.

create function public.save_connection(
  p_id uuid, p_provider text, p_account_id text, p_account_label text, p_scopes text[], p_ciphertext text, p_key_version text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_id uuid;
begin
  -- The demo account is shared: no personal account may be connected to it.
  if coalesce((select p.is_demo from public.profiles p where p.user_id = v_uid), false) then
    raise exception 'the demo account cannot connect external accounts' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('pios.connections'), hashtext(v_uid::text));
  select c.id into v_id from public.connections c
    where c.user_id = v_uid and c.provider = p_provider and c.account_id = p_account_id for update;
  -- The ciphertext is bound to the connection id: the caller must have encrypted for this very row.
  if v_id is not null and v_id <> p_id then raise exception 'connection exists under another id' using errcode = '40001'; end if;
  if v_id is null then
    if (select count(*) from public.connections c where c.user_id = v_uid) >= 10 then
      raise exception 'too many connections' using errcode = '54000';
    end if;
    insert into public.connections (id, user_id, provider, account_id, account_label, scopes)
      values (p_id, v_uid, p_provider, p_account_id, p_account_label, p_scopes);
  else
    update public.connections set account_label = p_account_label, scopes = p_scopes, status = 'active',
        connected_at = private.now(), last_error = null, retry_at = null
      where id = p_id and user_id = v_uid;
  end if;
  insert into private.connection_secrets (connection_id, user_id, ciphertext, key_version)
    values (p_id, v_uid, p_ciphertext, p_key_version)
    on conflict (connection_id) do update set ciphertext = excluded.ciphertext, key_version = excluded.key_version,
      version = private.connection_secrets.version + 1, refresh_until = null, updated_at = private.now();
  return p_id;
end $$;

create function public.connection_secret(p_id uuid)
returns table (ciphertext text, key_version text, version integer)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  return query select s.ciphertext, s.key_version, s.version
    from private.connection_secrets s join public.connections c on c.id = s.connection_id
    where s.connection_id = p_id and s.user_id = v_uid and c.user_id = v_uid and c.status <> 'disconnected';
end $$;

-- Refresh tokens can be single-use (GitHub rotates them): one refresher at a time, and the new pair is
-- stored only over the version it came from.
create function public.claim_secret_refresh(p_id uuid, p_version integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  update private.connection_secrets s set refresh_until = private.now() + interval '30 seconds'
    where s.connection_id = p_id and s.user_id = v_uid and s.version = p_version
      and (s.refresh_until is null or s.refresh_until < private.now());
  return found;
end $$;

create function public.swap_connection_secret(p_id uuid, p_version integer, p_ciphertext text, p_key_version text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  update private.connection_secrets s set ciphertext = p_ciphertext, key_version = p_key_version,
      version = s.version + 1, refresh_until = null, updated_at = private.now()
    where s.connection_id = p_id and s.user_id = v_uid and s.version = p_version;
  return found;
end $$;

-- Access ends here at once, whether or not the provider could be reached.
create function public.disconnect_connection(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  perform 1 from public.connections c where c.id = p_id and c.user_id = v_uid for update;
  if not found then raise exception 'connection not found' using errcode = 'P0002'; end if;
  delete from private.connection_secrets s where s.connection_id = p_id and s.user_id = v_uid;
  update public.connections set status = 'disconnected', scopes = '{}', retry_at = null, last_error = null
    where id = p_id and user_id = v_uid;
  update public.sync_runs set status = 'failed', error_code = 'disconnected', finished_at = private.now()
    where connection_id = p_id and user_id = v_uid and status = 'running';
  insert into public.audit_log (user_id, action, target_type, target_id) values (v_uid, 'disconnect', 'connections', p_id);
end $$;

-- ── Sync runs: one at a time, bounded per hour ──────────────────────────────
create function public.claim_sync(p_connection_id uuid, p_trigger text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  c public.connections%rowtype;
  v_run uuid;
begin
  select * into c from public.connections x where x.id = p_connection_id and x.user_id = v_uid for update;
  if not found then raise exception 'connection not found' using errcode = 'P0002'; end if;
  if c.status <> 'active' then raise exception 'connection is not active' using errcode = '55000'; end if;
  if c.retry_at is not null and c.retry_at > private.now() then raise exception 'provider asked to wait' using errcode = '53400'; end if;
  -- A run whose server died is closed, so it cannot block the next one.
  update public.sync_runs set status = 'failed', error_code = 'stalled', finished_at = private.now()
    where connection_id = p_connection_id and status = 'running' and started_at < private.now() - interval '5 minutes';
  if exists (select 1 from public.sync_runs r where r.connection_id = p_connection_id and r.status = 'running') then
    raise exception 'a sync is already running' using errcode = '55P03';
  end if;
  if (select count(*) from public.sync_runs r where r.connection_id = p_connection_id and r.started_at > private.now() - interval '1 hour') >= 30 then
    raise exception 'too many syncs this hour' using errcode = '54000';
  end if;
  insert into public.sync_runs (user_id, connection_id, trigger) values (v_uid, p_connection_id, p_trigger) returning id into v_run;
  return v_run;
end $$;

create function public.finish_sync(p_run_id uuid, p_status text, p_counts jsonb, p_error text default null, p_batch_id uuid default null, p_retry_at timestamptz default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_conn uuid;
begin
  if p_status not in ('done', 'partial', 'failed') then raise exception 'invalid status' using errcode = '22023'; end if;
  update public.sync_runs set status = p_status, counts = p_counts, error_code = p_error, batch_id = p_batch_id, finished_at = private.now()
    where id = p_run_id and user_id = v_uid and status = 'running' returning connection_id into v_conn;
  if v_conn is null then return; end if; -- closed meanwhile (disconnected or stalled)
  update public.connections set last_error = p_error,
      last_synced_at = case when p_status = 'done' then private.now() else last_synced_at end,
      retry_at = case when p_retry_at is null then null else least(p_retry_at, private.now() + interval '24 hours') end
    where id = v_conn and user_id = v_uid;
  -- The log keeps the last 50 runs of a connection.
  delete from public.sync_runs r where r.connection_id = v_conn and r.id not in (
    select k.id from public.sync_runs k where k.connection_id = v_conn order by k.started_at desc limit 50);
end $$;

revoke all on function private.guard_connections() from public, anon, authenticated;
revoke all on function
  public.save_connection(uuid, text, text, text, text[], text, text), public.connection_secret(uuid),
  public.claim_secret_refresh(uuid, integer), public.swap_connection_secret(uuid, integer, text, text),
  public.disconnect_connection(uuid), public.claim_sync(uuid, text), public.finish_sync(uuid, text, jsonb, text, uuid, timestamptz)
from public, anon, authenticated, service_role;
grant execute on function
  public.save_connection(uuid, text, text, text, text[], text, text), public.connection_secret(uuid),
  public.claim_secret_refresh(uuid, integer), public.swap_connection_secret(uuid, integer, text, text),
  public.disconnect_connection(uuid), public.claim_sync(uuid, text), public.finish_sync(uuid, text, jsonb, text, uuid, timestamptz)
to authenticated;

-- ── Sources: where the text came from, and whether a model may read it ──────
alter table public.sources
  add column provider text check (provider in ('github', 'google_calendar', 'google_drive')),
  add column connection_id uuid,
  add column external_url text check (external_url ~ '^https?://' and char_length(external_url) <= 1000),
  add column ai_access text not null default 'allowed' constraint sources_ai_access_check check (ai_access in ('allowed', 'private')),
  add constraint sources_connection_fkey foreign key (connection_id, user_id) references public.connections (id, user_id) on delete set null (connection_id);
create index sources_connection on public.sources (connection_id) where connection_id is not null;
grant insert (provider, connection_id, external_url, ai_access) on public.sources to authenticated;
grant update (ai_access) on public.sources to authenticated;
create index sources_private on public.sources (user_id) where ai_access = 'private';

-- Same guard. Two more things may change: the AI setting (a setting, not content), and the connection,
-- which may only be cleared (when its row is deleted) and never pointed elsewhere.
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

-- Knowledge written from a private source is private, in the same transaction that writes it: there is
-- no moment in which imported text could reach a model because a later step had not run yet.
create function private.inherit_source_privacy() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.source_id is not null and exists (select 1 from public.sources s where s.id = new.source_id and s.ai_access = 'private') then
    update public.memories set ai_access = 'private' where id = new.memory_id and ai_access <> 'private';
  end if;
  return null;
end $$;
create trigger inherit_source_privacy after insert on public.memory_versions
  for each row execute function private.inherit_source_privacy();
revoke all on function private.inherit_source_privacy() from public, anon, authenticated;

comment on table public.connections is 'One external account the owner connected, read-only. Tokens are in private.connection_secrets, encrypted by the app.';
comment on table public.external_items is 'Ids and hashes of what was seen at a provider, for change detection and dedup. Never its words.';
