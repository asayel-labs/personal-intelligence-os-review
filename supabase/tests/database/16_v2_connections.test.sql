-- Connections, encrypted secrets, items, runs — isolation, grants, state, privacy
-- of imported knowledge, disconnection and deletion.
begin;
set search_path = public, extensions, tests;
select plan(49);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');
create temp table ids (k text primary key, v uuid) on commit drop;
grant all on ids to authenticated, anon;
insert into ids values ('gh', gen_random_uuid()), ('cal', gen_random_uuid()), ('omar', gen_random_uuid());
create function pg_temp.id(p text) returns uuid language sql as $$ select v from ids where k = p $$;

-- Connect
select tests.as_user('noura');
select lives_ok($$select public.save_connection(pg_temp.id('gh'), 'github', '7', 'noura-dev', '{}', repeat('c', 40), 'v1')$$, 'a connection is saved with its ciphertext');
select is((select status || '/' || ai_access from public.connections), 'active/private', 'active, and private to AI by default');
select throws_ok($$insert into public.connections (id, user_id, provider, account_id, account_label) values (gen_random_uuid(), auth.uid(), 'github', '8', 'x')$$, '42501', null, 'a connection cannot be inserted directly');
select throws_ok($$select public.save_connection(gen_random_uuid(), 'gmail', '7', 'x', '{}', repeat('c', 40), 'v1')$$, '23514', null, 'an unknown provider is refused');
select throws_ok($$select public.save_connection(gen_random_uuid(), 'github', '7', 'noura-dev', '{}', repeat('d', 40), 'v1')$$, '40001', null, 'the same account keeps its connection id');
select throws_ok($$update public.connections set account_label = 'other'$$, '42501', null, 'the label is not the client''s to set');

-- Secrets
select throws_ok($$select * from private.connection_secrets$$, '42501', null, 'the secrets table cannot be read by a client');
select is((select version from public.connection_secret(pg_temp.id('gh'))), 1, 'the owner''s server call gets the ciphertext');
select ok(public.claim_secret_refresh(pg_temp.id('gh'), 1), 'one request claims the refresh');
select ok(not public.claim_secret_refresh(pg_temp.id('gh'), 1), 'a second one does not');
select ok(public.swap_connection_secret(pg_temp.id('gh'), 1, repeat('e', 40), 'v1'), 'the new pair replaces the version it came from');
select ok(not public.swap_connection_secret(pg_temp.id('gh'), 1, repeat('f', 40), 'v1'), 'a late pair is refused');
select is((select version from public.connection_secret(pg_temp.id('gh'))), 2, 'the version moved once');

-- Resources, items
insert into public.connection_resources (user_id, connection_id, external_id, name) values (auth.uid(), pg_temp.id('gh'), '100', 'noura/thesis');
insert into ids select 'res', id from public.connection_resources;
select lives_ok($$insert into public.external_items (user_id, connection_id, resource_id, external_id, fingerprint) values (auth.uid(), pg_temp.id('gh'), pg_temp.id('res'), 'repo:100', repeat('a', 64))$$, 'an item is recorded by id and hash');
select throws_ok($$insert into public.external_items (user_id, connection_id, resource_id, external_id, fingerprint) values (auth.uid(), pg_temp.id('gh'), pg_temp.id('res'), 'repo:100', repeat('b', 64))$$, '23505', null, 'the same external thing is recorded once');

-- Runs
select lives_ok($$insert into ids select 'run', public.claim_sync(pg_temp.id('gh'), 'manual')$$, 'a run starts');
select throws_ok($$select public.claim_sync(pg_temp.id('gh'), 'manual')$$, '55P03', null, 'one run at a time');
select throws_ok($$update public.sync_runs set status = 'done'$$, '42501', null, 'the log is not the client''s to write');
select lives_ok($$select public.finish_sync(pg_temp.id('run'), 'partial', '{"new":2}', 'rate_limited', null, now() + interval '10 minutes')$$, 'a run ends with counts and a code');
select throws_ok($$select public.claim_sync(pg_temp.id('gh'), 'manual')$$, '53400', null, 'no run before the time the provider asked for');
select is((select last_synced_at from public.connections), null, 'an incomplete run is not a full reading');

-- States
select lives_ok($$update public.connections set status = 'paused'$$, 'the owner pauses');
select throws_ok($$select public.claim_sync(pg_temp.id('gh'), 'manual')$$, '55000', null, 'a paused stream is not read');
select lives_ok($$update public.connections set status = 'needs_reauth'$$, 'access is lost');
select throws_ok($$update public.connections set status = 'active'$$, '42501', null, 'only a new sign-in brings it back');
select lives_ok($$select public.save_connection(pg_temp.id('gh'), 'github', '7', 'noura-dev', '{}', repeat('g', 40), 'v2')$$, 'signing in again');
select is((select status from public.connections), 'active', '…restores the same connection');

-- Private sources make private knowledge
insert into public.sources (user_id, kind, title, sha256, byte_size, provider, connection_id, ai_access)
  values (auth.uid(), 'connected', 'GitHub · thesis', repeat('1', 64), 10, 'github', pg_temp.id('gh'), 'private');
insert into ids select 'src', id from public.sources;
insert into public.source_chunks (user_id, source_id, idx, content, char_start, char_end) values (auth.uid(), pg_temp.id('src'), 0, 'GitHub: thesis', 0, 14);
insert into public.review_batches (user_id, origin, title) values (auth.uid(), 'connector', 'GitHub');
insert into ids select 'batch', id from public.review_batches;
insert into public.proposals (user_id, batch_id, type, origin, source_id, payload) values (auth.uid(), pg_temp.id('batch'), 'memory', 'connector', pg_temp.id('src'),
  jsonb_build_object('kind', 'project', 'title', 'thesis', 'content', 'A thesis.', 'valid_from', '2026-01-01', 'source_id', pg_temp.id('src')));
select is((select count(*)::int from public.memories), 0, 'a proposal is not knowledge');
select lives_ok($$select public.approve_batch(pg_temp.id('batch'))$$, 'the owner approves');
select is((select m.ai_access || '/' || v.origin from public.memories m join public.memory_versions v on v.memory_id = m.id), 'private/connector', 'the item is private from its first moment');
insert into ids select 'mem', id from public.memories;
select lives_ok($$update public.memories set ai_access = 'allowed'$$, 'the owner opens it to AI');
select lives_ok($$select public.record_change(pg_temp.id('mem'), 'update', 'thesis', 'Changed.', '2026-02-01', null, 'source changed', pg_temp.id('src'))$$, 'a new version from the same private source');
select is((select ai_access from public.memories), 'private', '…closes it again');
select throws_ok($$update public.sources set title = 'x'$$, '42501', null, 'a source stays immutable');
select throws_ok($$update public.sources set connection_id = null$$, '42501', null, 'a client cannot detach a source');
select lives_ok($$update public.sources set ai_access = 'allowed'$$, 'its AI setting may change');

-- Another account sees and touches nothing
select tests.as_user('omar');
select is((select count(*)::int from public.connections) + (select count(*)::int from public.connection_resources) + (select count(*)::int from public.external_items) + (select count(*)::int from public.sync_runs), 0, 'nothing of another account is visible');
select is((select count(*)::int from public.connection_secret(pg_temp.id('gh'))), 0, 'nor its ciphertext');
select throws_ok($$select public.disconnect_connection(pg_temp.id('gh'))$$, 'P0002', null, 'nor can it be disconnected');
select throws_ok($$select public.claim_sync(pg_temp.id('gh'), 'manual')$$, 'P0002', null, 'nor read');
select ok(not public.swap_connection_secret(pg_temp.id('gh'), 3, repeat('z', 40), 'v1'), 'nor its secret replaced');
select throws_ok($$insert into public.connection_resources (user_id, connection_id, external_id, name) values (auth.uid(), pg_temp.id('gh'), '1', 'x')$$, '23503', null, 'nor followed into');
select throws_ok($$select public.save_connection(pg_temp.id('gh'), 'github', '9', 'x', '{}', repeat('c', 40), 'v1')$$, null, null, 'nor its id taken');
select tests.as_anon();
select throws_ok($$select * from public.connections$$, '42501', null, 'a signed-out visitor is refused');
select throws_ok($$select public.connection_secret(pg_temp.id('gh'))$$, '42501', null, '…and cannot call the functions');

-- Disconnect, delete
select tests.as_user('noura');
select lives_ok($$select public.disconnect_connection(pg_temp.id('gh'))$$, 'disconnect');
reset role;
select is((select count(*)::int from private.connection_secrets), 0, 'the secret is gone');
select is((select count(*)::int from public.memories), 1, 'approved knowledge stays');
delete from public.connections;
select is((select count(*)::int from public.sources where connection_id is null) + (select count(*)::int from public.external_items), 1, 'deleting the connection keeps the source and drops the items');
select * from finish();
rollback;
