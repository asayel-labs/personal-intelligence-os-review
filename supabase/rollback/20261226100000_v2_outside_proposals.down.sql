-- Rollback of proposals from outside tools. Approved knowledge is untouched. Tools that may only suggest are ended,
-- and originals sent by tools lose their provider name, which the earlier version does not know.
-- No begin/commit here: the release script runs every step of a rollback as one transaction.
drop trigger share_when_new on public.memories;
drop function private.share_when_new();
alter table public.profiles drop column share_new;
drop function public.forget_connection_links(uuid);
drop function public.mcp_propose(text, text, jsonb);
drop function public.set_mcp_scopes(uuid, text[]);
drop table public.mcp_submissions;
delete from public.mcp_requests where tool = 'propose' or outcome = 'limited';
alter table public.mcp_requests drop column sent, drop column kept,
  drop constraint mcp_requests_tool_check, drop constraint mcp_requests_outcome_check;
alter table public.mcp_requests
  add constraint mcp_requests_tool_check check (tool in ('search', 'fetch', 'changes')),
  add constraint mcp_requests_outcome_check check (outcome in ('ok', 'empty', 'not_found', 'scope'));
delete from public.mcp_grants where not 'knowledge:read' = any (scopes);
delete from private.mcp_codes where 'knowledge:propose' = any (scopes); -- the others belong to tools that stay connected
alter table public.mcp_grants drop constraint mcp_grants_scopes_check;
update public.mcp_grants set scopes = array_remove(scopes, 'knowledge:propose');
alter table public.mcp_grants add constraint mcp_grants_scopes_check check (scopes <@ array['knowledge:read', 'evidence:read', 'history:read'] and 'knowledge:read' = any (scopes));
alter table public.sources disable trigger user;
update public.sources set provider = null where provider = 'ai_tool';
alter table public.sources enable trigger user;
alter table public.sources drop constraint sources_provider_check;
alter table public.sources add constraint sources_provider_check check (provider in ('github', 'google_calendar', 'google_drive'));
create or replace function private.mcp_grant(p_token_hash text, p_resource text) returns public.mcp_grants
language sql stable security invoker set search_path = '' as $$
  select g.* from private.mcp_tokens t join public.mcp_grants g on g.id = t.grant_id
  where t.hash = p_token_hash and t.kind = 'access' and t.resource = p_resource and t.expires_at > private.now()
    and g.revoked_at is null and g.expires_at > private.now();
$$;
create or replace function public.mcp_status(p_token_hash text, p_resource text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('scopes', to_jsonb(g.scopes), 'client_id', g.client_id) from private.mcp_grant(p_token_hash, p_resource) g where g.id is not null;
$$;
create or replace function public.mcp_consent(p_client_id text, p_client_name text, p_client_host text, p_redirect_uri text, p_challenge text, p_resource text, p_scopes text[], p_code_hash text)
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
drop function private.mcp_live(text, text);
drop function private.mcp_scopes_ok(text[]);
