-- Outside AI tools may read what the owner shared, and nothing else.
--
-- An outside tool never gets a database session. It holds a random token; the functions below take the
-- token's hash, find its grant, and return only shared items of that owner. There is no function here that
-- an outside tool can call and that writes knowledge. A stolen token can do exactly these reads, no more.

-- ── What may leave ──────────────────────────────────────────────────────────
-- A third permission, apart from import and from AI processing (Q5). Closed for every item, old and new.
alter table public.memories
  add column external_access text not null default 'closed'
    constraint memories_external_access_check check (external_access in ('closed', 'shared')),
  add constraint memories_private_not_shared check (external_access = 'closed' or ai_access = 'allowed');
comment on column public.memories.external_access is
  'Closed | shared. Only shared items are served to outside AI tools, and an item closed to AI cannot be shared.';
grant update (external_access) on public.memories to authenticated;
create index memories_shared on public.memories (user_id) where external_access = 'shared';

-- Closing an item to AI also stops sharing it, whoever closes it; opening it again does not share it again.
create function private.close_when_private() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.ai_access <> 'allowed' then new.external_access := 'closed'; end if;
  return new;
end $$;
create trigger close_when_private before insert or update of ai_access, external_access on public.memories
  for each row execute function private.close_when_private();

-- ── Who may read ────────────────────────────────────────────────────────────
create table public.mcp_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null check (char_length(client_id) between 1 and 300),
  client_name text not null check (char_length(client_name) between 1 and 80),
  client_host text not null check (char_length(client_host) between 1 and 200),
  scopes text[] not null check (scopes <@ array['knowledge:read', 'evidence:read', 'history:read'] and 'knowledge:read' = any (scopes)),
  created_at timestamptz not null default private.now(),
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  unique (id, user_id)
);
create unique index mcp_grants_one_live on public.mcp_grants (user_id, client_id) where revoked_at is null;

-- What was read: ids and outcomes. The question itself is not kept.
create table public.mcp_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  grant_id uuid not null,
  tool text not null check (tool in ('search', 'fetch', 'changes')),
  outcome text not null check (outcome in ('ok', 'empty', 'not_found', 'scope')),
  items uuid[] not null default '{}' check (cardinality(items) <= 60),
  created_at timestamptz not null default private.now(),
  foreign key (grant_id, user_id) references public.mcp_grants (id, user_id) on delete cascade
);
create index mcp_requests_grant on public.mcp_requests (grant_id, created_at desc);
create index mcp_requests_user on public.mcp_requests (user_id, created_at desc);

-- Hashes only, in the schema the API does not expose.
create table private.mcp_codes (
  hash text primary key check (hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null, client_name text not null, client_host text not null,
  redirect_uri text not null, challenge text not null, resource text not null, scopes text[] not null,
  expires_at timestamptz not null,
  grant_id uuid references public.mcp_grants (id) on delete cascade -- set once used
);
create index mcp_codes_user on private.mcp_codes (user_id);
create table private.mcp_tokens (
  hash text primary key check (hash ~ '^[0-9a-f]{64}$'),
  grant_id uuid not null references public.mcp_grants (id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  resource text not null,
  expires_at timestamptz not null,
  used_at timestamptz
);
create index mcp_tokens_grant on private.mcp_tokens (grant_id);
alter table private.mcp_codes enable row level security;
alter table private.mcp_tokens enable row level security;
revoke all on private.mcp_codes, private.mcp_tokens from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['mcp_grants', 'mcp_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy owner_select on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- ── Authorization ───────────────────────────────────────────────────────────
create function private.mcp_end(p_grant uuid) returns void
language sql security invoker set search_path = '' as $$
  update public.mcp_grants set revoked_at = private.now() where id = p_grant and revoked_at is null;
  delete from private.mcp_tokens where grant_id = p_grant;
$$;

-- The owner's consent, as the signed-in owner. Good for one exchange within five minutes.
create function public.mcp_consent(p_client_id text, p_client_name text, p_client_host text, p_redirect_uri text, p_challenge text, p_resource text, p_scopes text[], p_code_hash text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if coalesce((select p.is_demo from public.profiles p where p.user_id = v_uid), false) then
    raise exception 'the demo account cannot be read from outside' using errcode = '42501';
  end if;
  if p_challenge is null or p_challenge !~ '^[A-Za-z0-9_-]{43}$' or p_resource is null or p_redirect_uri is null
     or p_scopes is null or not (p_scopes <@ array['knowledge:read', 'evidence:read', 'history:read'] and 'knowledge:read' = any (p_scopes)) then
    raise exception 'invalid request' using errcode = '22023';
  end if;
  delete from private.mcp_codes c where c.user_id = v_uid and c.expires_at < private.now() - interval '1 day';
  if (select count(*) from private.mcp_codes c where c.user_id = v_uid and c.expires_at > private.now()) >= 10 then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  insert into private.mcp_codes (hash, user_id, client_id, client_name, client_host, redirect_uri, challenge, resource, scopes, expires_at)
  values (p_code_hash, v_uid, p_client_id, left(p_client_name, 80), p_client_host, p_redirect_uri, p_challenge, p_resource, p_scopes, private.now() + interval '5 minutes');
end $$;

-- Code → tokens. Answers {"ok": false} instead of raising, so that ending a grant on misuse is kept.
create function public.mcp_exchange(p_code_hash text, p_client_id text, p_redirect_uri text, p_challenge text, p_resource text, p_access_hash text, p_refresh_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c private.mcp_codes; g uuid;
begin
  select * into c from private.mcp_codes x where x.hash = p_code_hash for update;
  if not found then return '{"ok": false}'; end if;
  if c.grant_id is not null then
    perform private.mcp_end(c.grant_id); -- a code seen twice was copied (OAuth 2.1 §4.1.3)
    return '{"ok": false}';
  end if;
  if c.expires_at <= private.now() or c.client_id is distinct from p_client_id or c.redirect_uri is distinct from p_redirect_uri
     or c.challenge is distinct from p_challenge or c.resource is distinct from p_resource then
    delete from private.mcp_codes x where x.hash = p_code_hash;
    return '{"ok": false}';
  end if;
  -- One live grant per app: a new consent replaces the earlier one.
  perform pg_advisory_xact_lock(hashtext('pios.mcp_grant'), hashtext(c.user_id::text));
  perform private.mcp_end(x.id) from public.mcp_grants x where x.user_id = c.user_id and x.client_id = c.client_id and x.revoked_at is null;
  insert into public.mcp_grants (user_id, client_id, client_name, client_host, scopes, expires_at)
    values (c.user_id, c.client_id, c.client_name, c.client_host, c.scopes, private.now() + interval '90 days') returning id into g;
  update private.mcp_codes x set grant_id = g where x.hash = p_code_hash;
  insert into private.mcp_tokens (hash, grant_id, kind, resource, expires_at) values
    (p_access_hash, g, 'access', c.resource, private.now() + interval '1 hour'),
    (p_refresh_hash, g, 'refresh', c.resource, private.now() + interval '30 days');
  return jsonb_build_object('ok', true, 'scopes', to_jsonb(c.scopes));
end $$;

-- A refresh token is good once. The same one again within 30 seconds is a retry (a lost answer, two windows);
-- later it means a copy exists, and the grant ends.
create function public.mcp_refresh(p_refresh_hash text, p_client_id text, p_access_hash text, p_new_refresh_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t private.mcp_tokens; g public.mcp_grants;
begin
  select x.* into t from private.mcp_tokens x where x.hash = p_refresh_hash and x.kind = 'refresh' for update;
  if not found then return '{"ok": false}'; end if;
  select x.* into g from public.mcp_grants x where x.id = t.grant_id;
  if g.revoked_at is not null or g.expires_at <= private.now() or g.client_id is distinct from p_client_id or t.expires_at <= private.now() then
    return '{"ok": false}';
  end if;
  if t.used_at is not null and t.used_at < private.now() - interval '30 seconds' then
    perform private.mcp_end(g.id);
    return '{"ok": false}';
  end if;
  update private.mcp_tokens x set used_at = coalesce(x.used_at, private.now()) where x.hash = p_refresh_hash;
  delete from private.mcp_tokens x where x.grant_id = g.id and x.expires_at < private.now();
  insert into private.mcp_tokens (hash, grant_id, kind, resource, expires_at) values
    (p_access_hash, g.id, 'access', t.resource, least(private.now() + interval '1 hour', g.expires_at)),
    (p_new_refresh_hash, g.id, 'refresh', t.resource, least(private.now() + interval '30 days', g.expires_at));
  return jsonb_build_object('ok', true, 'scopes', to_jsonb(g.scopes));
end $$;

-- The app gives up its own access (RFC 7009). Knowing either token is enough, and ends the whole grant.
create function public.mcp_forget(p_token_hash text) returns void
language sql security definer set search_path = '' as $$
  select private.mcp_end(t.grant_id) from private.mcp_tokens t where t.hash = p_token_hash;
$$;

-- The owner ends it. Takes effect on the next request: tokens are looked up every time.
create function public.revoke_mcp_grant(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  perform 1 from public.mcp_grants g where g.id = p_id and g.user_id = v_uid;
  if not found then raise exception 'grant not found' using errcode = 'P0002'; end if;
  perform private.mcp_end(p_id);
  insert into public.audit_log (user_id, action, target_type, target_id) values (v_uid, 'revoke', 'mcp_grants', p_id);
end $$;

-- ── Reading ─────────────────────────────────────────────────────────────────
-- The live grant behind an access token issued for this server, or nothing.
create function private.mcp_grant(p_token_hash text, p_resource text) returns public.mcp_grants
language sql stable security invoker set search_path = '' as $$
  select g.* from private.mcp_tokens t join public.mcp_grants g on g.id = t.grant_id
  where t.hash = p_token_hash and t.kind = 'access' and t.resource = p_resource and t.expires_at > private.now()
    and g.revoked_at is null and g.expires_at > private.now();
$$;

create function public.mcp_status(p_token_hash text, p_resource text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('scopes', to_jsonb(g.scopes), 'client_id', g.client_id) from private.mcp_grant(p_token_hash, p_resource) g where g.id is not null;
$$;

-- 60 reads a minute and 2,000 a day for each app.
create function private.mcp_over_limit(p_grant uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select (select count(*) from public.mcp_requests r where r.grant_id = p_grant and r.created_at > private.now() - interval '1 minute') >= 60
      or (select count(*) from public.mcp_requests r where r.grant_id = p_grant and r.created_at > private.now() - interval '1 day') >= 2000;
$$;

create function private.mcp_log(p_grant public.mcp_grants, p_tool text, p_outcome text, p_items uuid[]) returns void
language sql security invoker set search_path = '' as $$
  insert into public.mcp_requests (user_id, grant_id, tool, outcome, items)
    values (p_grant.user_id, p_grant.id, p_tool, p_outcome, coalesce(p_items[1:60], '{}'));
  update public.mcp_grants set last_used_at = private.now() where id = p_grant.id;
  delete from public.mcp_requests r where r.user_id = p_grant.user_id and r.created_at < private.now() - interval '90 days';
$$;

-- The one definition of what an outside tool can see. Every read below goes through it.
create function private.mcp_visible(p_user uuid, p_sys timestamptz, p_valid timestamptz) returns setof public.memory_versions
language sql stable security invoker set search_path = '' as $$
  select v.* from public.memory_versions v join public.memories m on m.id = v.memory_id
  where m.user_id = p_user and v.user_id = p_user
    and m.external_access = 'shared' and m.ai_access = 'allowed' and m.status <> 'merged'
    and v.sys_period @> p_sys and v.valid_period @> p_valid and not v.retracted and v.redacted_at is null;
$$;

create function private.mcp_item(v public.memory_versions) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', v.memory_id, 'kind', m.kind, 'title', v.title, 'certainty', v.epistemic_status,
    'valid_from', v.valid_from, 'valid_to', v.valid_to, 'recorded_at', v.sys_from)
  from public.memories m where m.id = v.memory_id;
$$;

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

-- One item with what supports it, what it is related to and how it changed, as far as each was allowed.
create function public.mcp_fetch(p_token_hash text, p_resource text, p_id uuid, p_sys timestamptz default null, p_valid timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.mcp_grants := private.mcp_grant(p_token_hash, p_resource);
  v_sys timestamptz := coalesce(p_sys, private.now());
  v_valid timestamptz := coalesce(p_valid, v_sys);
  v public.memory_versions; v_out jsonb; v_ids uuid[]; v_lineage uuid[];
begin
  if g.id is null then return '{"error": "unauthorized"}'; end if;
  if private.mcp_over_limit(g.id) then return '{"error": "limited"}'; end if;
  if (p_sys is not null or p_valid is not null) and not 'history:read' = any (g.scopes) then
    perform private.mcp_log(g, 'fetch', 'scope', null);
    return '{"error": "scope"}';
  end if;
  select x.* into v from private.mcp_visible(g.user_id, v_sys, v_valid) x where x.memory_id = p_id order by x.version_no desc limit 1;
  if v.id is null then
    perform private.mcp_log(g, 'fetch', 'not_found', null); -- the same answer for "closed" and "does not exist"
    return '{"error": "not_found"}';
  end if;
  v_out := private.mcp_item(v) || jsonb_build_object('content', v.content);
  v_ids := array[v.memory_id];

  -- Relations, and contradictions open at that moment: both ends must be visible.
  with vis as (select x.memory_id, x.id, x.title from private.mcp_visible(g.user_id, v_sys, v_valid) x where x.memory_id <> v.memory_id),
  rel as (
    select l.relation_type, l.reason, case when l.from_memory_id = v.memory_id then 'outgoing' else 'incoming' end as direction, o.memory_id, o.title
    from public.memory_links l join vis o on o.memory_id = case when l.from_memory_id = v.memory_id then l.to_memory_id else l.from_memory_id end
    where l.user_id = g.user_id and v.memory_id in (l.from_memory_id, l.to_memory_id) and l.sys_period @> v_sys and l.valid_period @> v_valid
    order by l.sys_from, l.id limit 25
  ), con as (
    select o.memory_id, o.title from public.conflicts c join vis o on o.id = case when c.version_a = v.id then c.version_b else c.version_a end
    where c.user_id = g.user_id and v.id in (c.version_a, c.version_b) and c.relation = 'contradicts' and c.created_at <= v_sys and (c.resolved_at is null or c.resolved_at > v_sys) limit 10
  )
  select v_out || jsonb_build_object(
      'related', coalesce((select jsonb_agg(jsonb_build_object('id', r.memory_id, 'title', r.title, 'relation', r.relation_type, 'direction', r.direction, 'reason', r.reason)) from rel r), '[]'),
      'contradicts', coalesce((select jsonb_agg(jsonb_build_object('id', c.memory_id, 'title', c.title)) from con c), '[]')),
    v_ids || coalesce((select array_agg(r.memory_id) from rel r), '{}') || coalesce((select array_agg(c.memory_id) from con c), '{}')
  into v_out, v_ids;

  -- Quotes. Never from a source closed to AI, never from an excerpt that also supports an item closed to AI
  -- (the rule of the AI fence), and another item is named only when it is visible too.
  if 'evidence:read' = any (g.scopes) then
    with recursive line(id, parent, type, n) as (
      select v.id, v.supersedes_version_id, v.change_type, 0
      union all
      select p.id, p.supersedes_version_id, p.change_type, l.n + 1 from public.memory_versions p join line l on p.id = l.parent
      where l.type = 'carry' and l.n < 50 -- a carried version says the same thing as the one before it
    ) select array_agg(id) into v_lineage from line;
    select v_out || jsonb_build_object('evidence', coalesce(jsonb_agg(q.j), '[]')) into v_out from (
      select jsonb_build_object('quote', e.quote, 'stance', e.stance, 'source', s.title, 'source_type', coalesce(s.provider, s.kind::text), 'added_at', s.ingested_at, 'url', s.external_url) as j
      from public.evidence e join public.source_chunks c on c.id = e.cited_chunk_id join public.sources s on s.id = c.source_id
      where e.user_id = g.user_id and s.user_id = g.user_id and e.subject_version_id = any (v_lineage) and e.quote is not null
        and s.ai_access = 'allowed' and e.sys_period @> v_sys and s.ingested_at <= v_sys and c.created_at <= v_sys
        and not exists (select 1 from public.evidence e2 join public.memory_versions v2 on v2.id = e2.subject_version_id join public.memories m2 on m2.id = v2.memory_id
                        where e2.cited_chunk_id = c.id and m2.ai_access <> 'allowed')
      union all
      select jsonb_build_object('quote', e.quote, 'stance', e.stance, 'source', cv.title, 'source_type', 'knowledge', 'added_at', cv.sys_from, 'id', cv.memory_id)
      from public.evidence e join private.mcp_visible(g.user_id, v_sys, v_valid) cv on cv.id = e.cited_version_id
      where e.user_id = g.user_id and e.subject_version_id = any (v_lineage) and e.sys_period @> v_sys
      limit 10
    ) q;
  end if;

  if 'history:read' = any (g.scopes) then
    select v_out || jsonb_build_object('history', coalesce(jsonb_agg(jsonb_build_object('change', h.change_type, 'title', h.title, 'content', left(h.content, 2000),
        'valid_from', h.valid_from, 'valid_to', h.valid_to, 'recorded_at', h.sys_from, 'replaced_at', case when h.sys_to <= v_sys then h.sys_to end, 'reason', h.change_reason) order by h.sys_from, h.version_no), '[]')) into v_out
    from (select * from public.memory_versions x where x.memory_id = v.memory_id and x.user_id = g.user_id and not x.retracted and x.redacted_at is null
            and x.change_type <> 'carry' and x.sys_from <= v_sys order by x.version_no desc limit 20) h;
  end if;
  perform private.mcp_log(g, 'fetch', 'ok', v_ids);
  return jsonb_build_object('item', v_out);
end $$;

-- What became true between two dates, as known now.
create function public.mcp_changes(p_token_hash text, p_resource text, p_from timestamptz, p_to timestamptz, p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.mcp_grants := private.mcp_grant(p_token_hash, p_resource); v_out jsonb; v_ids uuid[];
begin
  if g.id is null then return '{"error": "unauthorized"}'; end if;
  if private.mcp_over_limit(g.id) then return '{"error": "limited"}'; end if;
  if not 'history:read' = any (g.scopes) then
    perform private.mcp_log(g, 'changes', 'scope', null);
    return '{"error": "scope"}';
  end if;
  select coalesce(jsonb_agg(private.mcp_item(x.v) || jsonb_build_object('change', (x.v).change_type, 'content', left((x.v).content, 500),
             'before', left(x.before, 500), 'reason', (x.v).change_reason) order by (x.v).valid_from, (x.v).memory_id), '[]'), array_agg((x.v).memory_id)
    into v_out, v_ids
  from (
    select v, (select b.content from public.memory_versions b where b.id = v.supersedes_version_id and b.user_id = g.user_id and b.redacted_at is null and not b.retracted) as before
    from public.memory_versions v join public.memories m on m.id = v.memory_id
    where m.user_id = g.user_id and v.user_id = g.user_id and m.external_access = 'shared' and m.ai_access = 'allowed' and m.status <> 'merged'
      and v.sys_to is null and not v.retracted and v.redacted_at is null and v.change_type <> 'carry'
      and v.valid_from >= p_from and v.valid_from <= p_to
    order by v.valid_from desc, v.memory_id limit least(greatest(coalesce(p_limit, 20), 1), 50)
  ) x;
  perform private.mcp_log(g, 'changes', case when v_ids is null then 'empty' else 'ok' end, v_ids);
  return jsonb_build_object('changes', v_out);
end $$;

-- ── Execute grants ──────────────────────────────────────────────────────────
revoke all on function private.close_when_private(), private.mcp_end(uuid), private.mcp_grant(text, text), private.mcp_over_limit(uuid),
  private.mcp_log(public.mcp_grants, text, text, uuid[]), private.mcp_visible(uuid, timestamptz, timestamptz), private.mcp_item(public.memory_versions),
  public.mcp_consent(text, text, text, text, text, text, text[], text), public.revoke_mcp_grant(uuid),
  public.mcp_exchange(text, text, text, text, text, text, text), public.mcp_refresh(text, text, text, text), public.mcp_forget(text), public.mcp_status(text, text),
  public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer),
  public.mcp_fetch(text, text, uuid, timestamptz, timestamptz), public.mcp_changes(text, text, timestamptz, timestamptz, integer)
from public, anon, authenticated, service_role;
grant execute on function public.mcp_consent(text, text, text, text, text, text, text[], text), public.revoke_mcp_grant(uuid) to authenticated;
-- An outside tool has no session, so these run as anon; each is useless without a 256-bit secret.
grant execute on function
  public.mcp_exchange(text, text, text, text, text, text, text), public.mcp_refresh(text, text, text, text), public.mcp_forget(text), public.mcp_status(text, text),
  public.mcp_search(text, text, text, public.memory_kind[], public.memory_kind[], timestamptz, timestamptz, integer),
  public.mcp_fetch(text, text, uuid, timestamptz, timestamptz), public.mcp_changes(text, text, timestamptz, timestamptz, integer)
to anon;
