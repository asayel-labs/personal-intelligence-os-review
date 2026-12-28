-- An outside AI tool may suggest knowledge. It still cannot write any.
--
-- What a tool sends lands in mcp_submissions and nowhere else. The app turns it into ordinary proposals in the
-- owner's own session, by code, when the owner opens it; only the owner's approval makes knowledge of it.

-- ── Reading and suggesting are two permissions ─────────────────────────────
alter table public.mcp_grants drop constraint mcp_grants_scopes_check;
alter table public.mcp_grants add constraint mcp_grants_scopes_check check (
  scopes <@ array['knowledge:read', 'evidence:read', 'history:read', 'knowledge:propose']
  -- Evidence and history belong to reading.
  and ('knowledge:read' = any (scopes) or not scopes && array['evidence:read', 'history:read']));

create function private.mcp_scopes_ok(p text[]) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select coalesce(cardinality(p) > 0 and p <@ array['knowledge:read', 'evidence:read', 'history:read', 'knowledge:propose']
    and ('knowledge:read' = any (p) or not p && array['evidence:read', 'history:read']), false);
$$;

create or replace function public.mcp_consent(p_client_id text, p_client_name text, p_client_host text, p_redirect_uri text, p_challenge text, p_resource text, p_scopes text[], p_code_hash text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if coalesce((select p.is_demo from public.profiles p where p.user_id = v_uid), false) then
    raise exception 'the demo account cannot be read from outside' using errcode = '42501';
  end if;
  if p_challenge is null or p_challenge !~ '^[A-Za-z0-9_-]{43}$' or p_resource is null or p_redirect_uri is null or not private.mcp_scopes_ok(p_scopes) then
    raise exception 'invalid request' using errcode = '22023';
  end if;
  delete from private.mcp_codes c where c.user_id = v_uid and c.expires_at < private.now() - interval '1 day';
  if (select count(*) from private.mcp_codes c where c.user_id = v_uid and c.expires_at > private.now()) >= 10 then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  insert into private.mcp_codes (hash, user_id, client_id, client_name, client_host, redirect_uri, challenge, resource, scopes, expires_at)
  values (p_code_hash, v_uid, p_client_id, left(p_client_name, 80), p_client_host, p_redirect_uri, p_challenge, p_resource, p_scopes, private.now() + interval '5 minutes');
end $$;

-- The owner changes what a connected tool may do. Tokens carry no permissions, so it holds from the next request.
create function public.set_mcp_scopes(p_id uuid, p_scopes text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  if not private.mcp_scopes_ok(p_scopes) then raise exception 'invalid permissions' using errcode = '22023'; end if;
  update public.mcp_grants g set scopes = p_scopes where g.id = p_id and g.user_id = v_uid and g.revoked_at is null and g.expires_at > private.now();
  if not found then raise exception 'grant not found' using errcode = 'P0002'; end if;
  insert into public.audit_log (user_id, action, target_type, target_id) values (v_uid, 'permissions', 'mcp_grants', p_id);
end $$;

-- Every reading function starts from mcp_grant: a tool that may only suggest gets nothing from any of them.
create function private.mcp_live(p_token_hash text, p_resource text) returns public.mcp_grants
language sql stable security invoker set search_path = '' as $$
  select g.* from private.mcp_tokens t join public.mcp_grants g on g.id = t.grant_id
  where t.hash = p_token_hash and t.kind = 'access' and t.resource = p_resource and t.expires_at > private.now()
    and g.revoked_at is null and g.expires_at > private.now();
$$;
create or replace function private.mcp_grant(p_token_hash text, p_resource text) returns public.mcp_grants
language sql stable security invoker set search_path = '' as $$
  select g.* from private.mcp_live(p_token_hash, p_resource) g where 'knowledge:read' = any (g.scopes);
$$;
create or replace function public.mcp_status(p_token_hash text, p_resource text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('scopes', to_jsonb(g.scopes), 'client_id', g.client_id) from private.mcp_live(p_token_hash, p_resource) g where g.id is not null;
$$;

-- ── What a tool sent ────────────────────────────────────────────────────────
create table public.mcp_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  grant_id uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  -- The text is emptied once it became a proposal: from then on it lives there and in its source.
  kind public.memory_kind,
  title text check (char_length(title) between 1 and 200),
  content text check (char_length(content) between 1 and 2000),
  basis text not null check (basis in ('said', 'inferred')),
  quote text check (char_length(quote) between 1 and 1000),
  since date,
  about uuid,
  state text not null default 'new' check (state in ('new', 'working', 'done')),
  outcome text check (outcome in ('proposed', 'change', 'known', 'repeat', 'refused')),
  claimed_at timestamptz,
  created_at timestamptz not null default private.now(),
  unique (user_id, fingerprint),
  check ((state = 'done') = (outcome is not null)),
  check (state = 'done' or (kind is not null and title is not null and content is not null)),
  foreign key (grant_id, user_id) references public.mcp_grants (id, user_id) on delete cascade
);
create index mcp_submissions_open on public.mcp_submissions (user_id) where state <> 'done';
create index mcp_submissions_grant on public.mcp_submissions (grant_id, created_at desc);
alter table public.mcp_submissions enable row level security;
create policy owner_select on public.mcp_submissions for select to authenticated using (user_id = (select auth.uid()));
create policy owner_update on public.mcp_submissions for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.mcp_submissions from anon, authenticated;
grant select on public.mcp_submissions to authenticated;
grant update (kind, title, content, quote, about, state, outcome, claimed_at) on public.mcp_submissions to authenticated;
grant all on public.mcp_submissions to service_role;

-- The same log as reading: how many were sent, how many of them were new.
alter table public.mcp_requests drop constraint mcp_requests_tool_check, drop constraint mcp_requests_outcome_check;
alter table public.mcp_requests
  add constraint mcp_requests_tool_check check (tool in ('search', 'fetch', 'changes', 'propose')),
  add constraint mcp_requests_outcome_check check (outcome in ('ok', 'empty', 'not_found', 'scope', 'limited')),
  add column sent smallint not null default 0 check (sent between 0 and 10),
  add column kept smallint not null default 0 check (kept between 0 and 10);

-- The answer never says whether something was known already: that would tell the tool what the owner did not share.
create function public.mcp_propose(p_token_hash text, p_resource text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.mcp_grants;
  v_sent integer;
  v_kept integer;
  v_day integer;
begin
  select * into g from private.mcp_live(p_token_hash, p_resource);
  if g.id is null then return '{"error": "unauthorized"}'; end if;
  if private.mcp_over_limit(g.id) then return '{"error": "limited"}'; end if;
  if not 'knowledge:propose' = any (g.scopes) then
    perform private.mcp_log(g, 'propose', 'scope', null);
    return '{"error": "propose_scope"}';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 10 then
    raise exception 'one to ten items' using errcode = '22023';
  end if;
  v_sent := jsonb_array_length(p_items);
  perform pg_advisory_xact_lock(hashtext('pios.mcp_propose'), hashtext(g.user_id::text));
  -- 20 a day for each tool, and never more than 200 unread ones in all.
  select count(*) into v_day from public.mcp_submissions s where s.grant_id = g.id and s.created_at > private.now() - interval '1 day';
  if v_day + v_sent > 20 or (select count(*) from public.mcp_submissions s where s.user_id = g.user_id and s.state <> 'done') + v_sent > 200 then
    insert into public.mcp_requests (user_id, grant_id, tool, outcome, sent) values (g.user_id, g.id, 'propose', 'limited', v_sent);
    return '{"error": "daily"}';
  end if;
  insert into public.mcp_submissions (user_id, grant_id, fingerprint, kind, title, content, basis, quote, since, about)
  select g.user_id, g.id,
    encode(sha256(convert_to((i ->> 'basis') || E'\n' || lower(regexp_replace((i ->> 'title') || E'\n' || (i ->> 'content'), '\s+', ' ', 'g')), 'UTF8')), 'hex'),
    (i ->> 'kind')::public.memory_kind, i ->> 'title', i ->> 'content', i ->> 'basis', i ->> 'quote', (i ->> 'since')::date, (i ->> 'about')::uuid
  from jsonb_array_elements(p_items) i
  on conflict (user_id, fingerprint) do nothing;
  get diagnostics v_kept = row_count;
  insert into public.mcp_requests (user_id, grant_id, tool, outcome, sent, kept) values (g.user_id, g.id, 'propose', 'ok', v_sent, v_kept);
  update public.mcp_grants set last_used_at = private.now() where id = g.id;
  return jsonb_build_object('received', v_sent);
end $$;

-- Text that came from a tool is a source like any other, named as what it is.
alter table public.sources drop constraint sources_provider_check;
alter table public.sources add constraint sources_provider_check check (provider in ('github', 'google_calendar', 'google_drive', 'ai_tool'));

-- ── One shared memory ───────────────────────────────────────────────────────
-- Off until the owner turns it on: from then on, new items are shared with the tools they allowed to read.
-- Items from connected accounts and items closed to AI stay closed (inherit_source_privacy, close_when_private).
alter table public.profiles add column share_new boolean not null default false;
grant update (share_new) on public.profiles to authenticated;
create function private.share_when_new() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.ai_access = 'allowed' and exists (select 1 from public.profiles p where p.user_id = new.user_id and p.share_new) then
    new.external_access := 'shared';
  end if;
  return new;
end $$;
-- Runs before close_when_private (alphabetical order would not matter: that one only ever closes).
create trigger share_when_new before insert on public.memories for each row execute function private.share_when_new();

revoke all on function private.mcp_scopes_ok(text[]), private.mcp_live(text, text), private.share_when_new(),
  public.set_mcp_scopes(uuid, text[]), public.mcp_propose(text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.set_mcp_scopes(uuid, text[]) to authenticated;
grant execute on function public.mcp_propose(text, text, jsonb) to anon;

-- ── Disconnecting a Google service ──────────────────────────────────
-- Links are never deleted through the API. This removes only those the owner approved from one of their own
-- connections, and only once it is disconnected; their proposals lose their words with them (on_link_removed).
create function public.forget_connection_links(p_id uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_n integer;
begin
  perform 1 from public.connections c where c.id = p_id and c.user_id = v_uid and c.status = 'disconnected' for update;
  if not found then raise exception 'no disconnected connection' using errcode = 'P0002'; end if;
  delete from public.memory_links l using public.proposals p, public.sources s
    where l.user_id = v_uid and p.user_id = v_uid and s.user_id = v_uid
      and l.proposal_id = p.id and p.source_id = s.id and s.connection_id = p_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.forget_connection_links(uuid) from public, anon, authenticated, service_role;
grant execute on function public.forget_connection_links(uuid) to authenticated;
