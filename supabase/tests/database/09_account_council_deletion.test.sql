-- Council session deletion (derived copies redacted, decision memory kept, owner only) and account
-- deletion (every row of the caller in every user table, nobody else's, never anon or the demo),
-- plus the re-authentication failure record (the only audit row a client may write).
begin;
set search_path = public, extensions, tests;
select plan(40);
select tests.share_tap();
select tests.create_user('alice');
select tests.create_user('bob');
select tests.create_user('demo');
update public.profiles set is_demo = true where user_id = tests.uid('demo');

-- Rows per user table (every public base table with a user_id column), counted as superuser.
create function pg_temp.user_rows(p_user uuid) returns jsonb language plpgsql as $$
declare r record; n bigint; acc jsonb := '{}'::jsonb;
begin
  for r in select c.table_name from information_schema.columns c
             join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
            where c.table_schema = 'public' and c.column_name = 'user_id' and t.table_type = 'BASE TABLE'
            order by c.table_name loop
    execute format('select count(*) from public.%I where user_id = $1', r.table_name) into n using p_user;
    acc := acc || jsonb_build_object(r.table_name, n);
  end loop;
  return acc;
end $$;

-- A user with something in every table: knowledge, a link, a source with a stored file, evidence,
-- a conflict, a pending proposal, a conversation, a dream run, usage, and a Council session.
create function pg_temp.fill(p_name text) returns void language plpgsql as $$
declare a record; b record; s uuid;
begin
  perform tests.as_user(p_name);
  select * into a from public.create_memory('project', p_name || ' project', 'Semantic search over Arabic references');
  select * into b from public.create_memory('fact', p_name || ' fact', 'Search needs pgvector');
  perform public.create_link(a.memory_id, b.memory_id, 'relates_to', 'Search needs vectors');
  insert into public.sources (kind, title, mime, sha256, storage_path)
    values ('upload', 'Plan', 'text/plain', repeat('a', 64), tests.uid(p_name) || '/src/plan.txt') returning id into s;
  insert into public.source_chunks (source_id, idx, content, char_start, char_end) values (s, 0, 'We need pgvector', 0, 16);
  insert into public.evidence (subject_version_id, cited_version_id, quote) values (a.version_id, b.version_id, 'Search needs pgvector');
  insert into public.conflicts (version_a, version_b, relation, explanation, detected_by)
    values (least(a.version_id, b.version_id), greatest(a.version_id, b.version_id), 'contradicts', 'x', 'user');
  insert into public.review_batches (origin, title) values ('inbox', 'Notes');
  insert into public.proposals (batch_id, type, payload, origin)
    select id, 'memory', '{"kind":"idea","title":"x","content":"y"}', 'inbox' from public.review_batches where title = 'Notes';
  insert into public.conversations (title) values ('Q');
  insert into public.messages (conversation_id, role, content) select id, 'user', 'What do I use?' from public.conversations;
  insert into public.dream_runs (status) values ('done');
  insert into public.usage_events (kind, model, tokens_in, tokens_out) values ('assistant', 'm', 10, 5);
  insert into public.council_sessions (question, evidence_snapshot)
    values ('Keep it?', jsonb_build_array(jsonb_build_object('type', 'version', 'id', a.version_id)));
  insert into public.council_turns (session_id, step, advisor, content)
    select id, 2, 'critical', '{"v":1,"status":"ok","inputs":{},"output":{}}' from public.council_sessions where question = 'Keep it?';
  -- Tables that exist only from 20261221120000_v2_evolution.
  perform public.set_change_label(a.version_id, 'new_knowledge');
  perform public.set_memory_domain(a.memory_id, 'projects');
  insert into public.evolution_narratives (selection_key, input_hash, locale, claims, cites)
    values ('all', repeat('b', 64), 'en', '[]', jsonb_build_array(jsonb_build_object('id', a.version_id)));
  -- Blind spots
  insert into public.gap_decisions (fingerprint, gap_type, memory_id, status) values ('stale:' || a.memory_id || ':-', 'stale', a.memory_id, 'dismissed');
  -- Connections
  perform public.save_connection(tests.uid(p_name || '-gh'), 'github', p_name, p_name, '{}', repeat('c', 40), 'v1');
  insert into public.connection_resources (connection_id, external_id, name) values (tests.uid(p_name || '-gh'), '1', 'repo');
  insert into public.external_items (connection_id, resource_id, external_id, fingerprint)
    select r.connection_id, r.id, 'repo:1', repeat('a', 64) from public.connection_resources r where r.connection_id = tests.uid(p_name || '-gh');
  perform public.finish_sync(public.claim_sync(tests.uid(p_name || '-gh'), 'manual'), 'done', '{}');
  insert into public.sources (kind, title, sha256, byte_size, provider, connection_id, ai_access)
    values ('connected', 'GitHub', md5(p_name) || md5(p_name), 1, 'github', tests.uid(p_name || '-gh'), 'private');
  -- Outside access
  perform public.mcp_consent('https://claude.ai/oauth/x', 'Claude', 'claude.ai', 'http://localhost/callback', repeat('c', 43), 'r', array['knowledge:read', 'knowledge:propose'], md5(p_name) || md5(p_name));
  perform tests.as_anon();
  perform public.mcp_exchange(md5(p_name) || md5(p_name), 'https://claude.ai/oauth/x', 'http://localhost/callback', repeat('c', 43), 'r', md5(p_name || 'a') || md5(p_name), md5(p_name || 'r') || md5(p_name));
  perform public.mcp_search(md5(p_name || 'a') || md5(p_name), 'r', 'vectors');
  perform public.mcp_propose(md5(p_name || 'a') || md5(p_name), 'r', '[{"kind": "goal", "title": "t", "content": "c", "basis": "said"}]');
  perform set_config('role', 'postgres', true);
end $$;
grant execute on function pg_temp.fill(text) to public;

select tests.clock('2026-12-01 09:00+00');
select pg_temp.fill('alice');
select pg_temp.fill('bob');
reset role;

-- ── Council session deletion ────────────────────────────────────────────────
-- Alice: a decided session (approved decision → decision memory) and a pending one.
select tests.as_user('alice');
create temp table m on commit drop as select * from public.create_memory('fact', 'Offer', 'The offer includes relocation support.');
grant all on m to public;
insert into public.council_sessions (question, frame, evidence_snapshot)
  values ('Take the offer?', 'f', jsonb_build_array(jsonb_build_object('type', 'version', 'id', (select version_id from m))));
create temp table s1 on commit drop as select id from public.council_sessions where question = 'Take the offer?';
grant all on s1 to public;
insert into public.council_turns (session_id, step, advisor, content)
  select (select id from s1), 5, 'chair', '{"v":1,"status":"ok","inputs":{},"output":{"recommendation":"Accept"}}';
insert into public.evidence (subject_turn_id, cited_version_id, quote)
  select t.id, (select version_id from m), 'relocation support' from public.council_turns t where t.session_id = (select id from s1);
insert into public.review_batches (origin, title) values ('council', 'Take the offer?');
insert into public.proposals (batch_id, type, origin, payload, rationale)
  select b.id, 'decision', 'council',
         jsonb_build_object('kind', 'decision', 'title', 'Accept', 'content', 'Accept the offer.', 'epistemic_status', 'decision',
                            'reason', 'Adopted from a Council Room synthesis', 'council_session_id', (select id from s1)),
         'Accept, given relocation support.'
  from public.review_batches b where b.title = 'Take the offer?';
insert into public.evidence (subject_proposal_id, cited_version_id, quote)
  select p.id, (select version_id from m), 'relocation support' from public.proposals p where p.payload ->> 'title' = 'Accept';
create temp table d on commit drop as
  select (a ->> 'memory_id')::uuid as memory_id, (a ->> 'version_id')::uuid as version_id, pid
  from (select public.approve_proposal(p.id) as a, p.id as pid from public.proposals p where p.payload ->> 'title' = 'Accept') x;
grant all on d to public;
update public.council_sessions set status = 'decided', decision_memory_id = (select memory_id from d), decided_at = private.now()
  where id = (select id from s1);

insert into public.council_sessions (question, frame) values ('Move abroad?', 'f');
create temp table s2 on commit drop as select id from public.council_sessions where question = 'Move abroad?';
grant all on s2 to public;
insert into public.review_batches (origin, title) values ('council', 'Move abroad?');
insert into public.proposals (batch_id, type, origin, payload)
  select b.id, 'decision', 'council', jsonb_build_object('kind', 'decision', 'title', 'Stay', 'content', 'Stay home.', 'council_session_id', (select id from s2))
  from public.review_batches b where b.title = 'Move abroad?';
reset role;

-- Another user and anon cannot delete it.
select tests.as_user('bob');
select throws_ok(format('select public.delete_council_session(%L)', (select id from s1)), 'P0002', null,
  'another user cannot delete alice''s council session');
reset role;
select tests.as_anon();
select throws_ok(format('select public.delete_council_session(%L)', (select id from s1)), '42501', null,
  'anon cannot delete a council session');
reset role;
select is((select count(*)::int from public.council_sessions where id = (select id from s1)), 1, 'the session survived both attempts');

select tests.as_user('alice');
select lives_ok(format('select public.delete_council_session(%L)', (select id from s1)), 'alice deletes her decided session');
reset role;
select is((select count(*)::int from public.council_sessions where id = (select id from s1)), 0, 'the session is gone');
select is((select count(*)::int from public.council_turns where session_id = (select id from s1)), 0, 'its turns are gone');
select is((select count(*)::int from public.evidence where subject_turn_id is not null and user_id = tests.uid('alice')
             and cited_version_id = (select version_id from m)), 0, 'the turns'' evidence is gone');
select is((select count(*)::int from public.evidence where subject_proposal_id = (select pid from d)), 0,
  'the decision proposal''s citations are gone');
select results_eq(format('select payload, rationale, status::text from public.proposals where id = %L', (select pid from d)),
  $$values ('{"redacted": true}'::jsonb, null::text, 'approved'::text)$$,
  'the decision proposal keeps its decision record but loses the synthesis text');
select is((select count(*)::int from public.review_batches where title = 'Take the offer?'), 0, 'its review batch (titled with the question) is gone');
select results_eq(format('select title, content from public.memory_versions where id = %L', (select version_id from d)),
  $$values ('Accept'::text, 'Accept the offer.'::text)$$, 'the decision memory stays intact');
select is((select count(*)::int from public.evidence where subject_version_id = (select version_id from d)), 1,
  'the decision memory keeps its own evidence');
select is((select proposal_id from public.memory_versions where id = (select version_id from d)), (select pid from d),
  'the decision version still points to its (redacted) proposal');
select ok(exists(select 1 from public.audit_log where action = 'delete' and target_type = 'council_sessions' and target_id = (select id from s1)),
  'the deletion is audited (ids only)');

select tests.as_user('alice');
select lives_ok(format('select public.delete_council_session(%L)', (select id from s2)), 'alice deletes a session awaiting decision');
select throws_ok(format('select public.delete_council_session(%L)', (select id from s2)), 'P0002', null, 'deleting it twice reports not found');
reset role;
select results_eq($$select status::text, payload from public.proposals where origin = 'council' and user_id = tests.uid('alice') and payload ->> 'title' is null and type = 'decision' and status = 'rejected'$$,
  $$values ('rejected'::text, '{"redacted": true}'::jsonb)$$, 'its pending proposal is redacted and can no longer be approved');
select is((select count(*)::int from public.council_sessions where user_id = tests.uid('bob')), 1, 'bob''s council session is untouched');

-- ── Re-authentication failures: the only audit row a client may write ──────
select tests.as_user('alice');
select lives_ok($$insert into public.audit_log (user_id, action, target_type) values (auth.uid(), 'reauth_failed', 'auth')$$,
  'a client may record its own failed re-authentication');
select throws_ok($$insert into public.audit_log (user_id, action, target_type) values (auth.uid(), 'delete', 'auth')$$,
  '42501', null, 'but no other action');
select throws_ok(format($$insert into public.audit_log (user_id, action, target_type) values (%L, 'reauth_failed', 'auth')$$, tests.uid('bob')),
  '42501', null, 'and never for another user');
select throws_ok($$insert into public.audit_log (user_id, action, target_type, created_at) values (auth.uid(), 'reauth_failed', 'auth', now() - interval '1 hour')$$,
  '42501', null, 'and cannot backdate it');
reset role;

-- ── Account deletion ────────────────────────────────────────────────────────
create temp table bob_before on commit drop as select pg_temp.user_rows(tests.uid('bob')) as r;
create temp table alice_before on commit drop as select pg_temp.user_rows(tests.uid('alice')) as r;
select ok((select count(*) >= 17 from jsonb_object_keys((select r from alice_before))), 'every user table is covered by the check');
select is((select array_agg(k order by k) from jsonb_each_text((select r from alice_before)) e(k, v) where v::bigint = 0), null,
  'before deletion alice has rows in every user table (so the check below is meaningful)');

select tests.as_anon();
select throws_ok($$select public.delete_account()$$, '42501', null, 'anon cannot delete an account');
reset role;
select ok(not has_function_privilege('service_role', 'public.delete_account()', 'execute'), 'service_role cannot call it either (no user)');

select tests.as_user('demo');
select throws_ok($$select public.delete_account()$$, '42501', 'the demo account cannot be deleted', 'the demo account cannot be deleted');
reset role;
select is((select count(*)::int from auth.users where id = tests.uid('demo')), 1, 'the demo account still exists');

-- Re-authentication is enforced in the database: the token's amr claim needs a password
-- sign-in within five minutes. tests.as_user sets no amr at all.
create function pg_temp.as_user_amr(p_name text, p_amr jsonb) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', tests.uid(p_name), 'role', 'authenticated', 'amr', p_amr)::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
select tests.as_user('alice');
select throws_ok($$select public.delete_account()$$, '42501', 'recent re-authentication required', 'a token without amr cannot delete the account');
reset role;
select pg_temp.as_user_amr('alice', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 600)));
select throws_ok($$select public.delete_account()$$, '42501', 'recent re-authentication required', 'a password sign-in 10 minutes ago is not fresh');
reset role;
select pg_temp.as_user_amr('alice', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint + 3600)));
select throws_ok($$select public.delete_account()$$, '42501', 'recent re-authentication required', 'a timestamp in the future is refused');
reset role;
select pg_temp.as_user_amr('alice', jsonb_build_array('password', jsonb_build_object('method', 'otp', 'timestamp', extract(epoch from now())::bigint)));
select throws_ok($$select public.delete_account()$$, '42501', 'recent re-authentication required', 'a fresh non-password method or an untimed entry does not count');
reset role;
select is(pg_temp.user_rows(tests.uid('alice')), (select r from alice_before), 'the refused calls deleted nothing');
select is((select array_agg(p.pronargs) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'delete_account'), array[0::smallint],
  'delete_account takes no argument: it can only ever delete the caller');
select pg_temp.as_user_amr('alice', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 30)));
create temp table res on commit drop as select public.delete_account() as r;
reset role;
select is((select r -> 'storage_paths_to_remove' from res), jsonb_build_array(tests.uid('alice') || '/src/plan.txt'),
  'it returns the storage paths for the server to remove');
select is((select array_agg(k order by k) from jsonb_each_text(pg_temp.user_rows(tests.uid('alice'))) e(k, v) where v::bigint <> 0), null,
  'no row of alice remains in any user table');
select is((select count(*)::int from auth.users where id = tests.uid('alice')), 0, 'the auth user is gone');
select is(pg_temp.user_rows(tests.uid('bob')), (select r from bob_before), 'bob''s rows are untouched, table by table');
select is((select count(*)::int from auth.users where id = tests.uid('bob')), 1, 'bob''s account exists');

select tests.as_user('alice');
select throws_ok($$select public.delete_account()$$, 'P0002', null, 'a second call with the old token finds no account');
reset role;

select * from finish();
rollback;
