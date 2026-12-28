-- Rollback of 20261225120100_v2_connections. Disconnect accounts first: dropping the secrets does not
-- revoke access at the provider. Approved knowledge and its sources stay.
--
-- V1 has no notion of a private source: it would read these originals to a model. They must be removed first
-- (each account: Disconnect, with "delete what was imported"), or this script stops here.
do $$ begin
  if exists (select 1 from public.sources where ai_access <> 'allowed') then
    raise exception 'private imported originals exist: V1 would send them to AI. Remove them before rolling back.';
  end if;
end $$;
drop trigger inherit_source_privacy on public.memory_versions;
drop function private.inherit_source_privacy();
drop index public.sources_private;
create or replace function private.guard_sources() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.ingested_at := private.now();
    new.trust := 'untrusted';
    return new;
  end if;
  if (to_jsonb(old) - 'storage_path') is distinct from (to_jsonb(new) - 'storage_path')
     or (old.storage_path is not null and new.storage_path is distinct from old.storage_path) then
    raise exception 'sources are immutable (storage_path may be set once)' using errcode = '42501';
  end if;
  return new;
end $$;
alter table public.sources drop column provider, drop column connection_id, drop column external_url, drop column ai_access;
drop function public.finish_sync(uuid, text, jsonb, text, uuid, timestamptz);
drop function public.claim_sync(uuid, text);
drop function public.disconnect_connection(uuid);
drop function public.swap_connection_secret(uuid, integer, text, text);
drop function public.claim_secret_refresh(uuid, integer);
drop function public.connection_secret(uuid);
drop function public.save_connection(uuid, text, text, text, text[], text, text);
drop table public.sync_runs;
drop table public.external_items;
drop table public.connection_resources;
drop table private.connection_secrets;
drop table public.connections;
drop function private.guard_connections();
