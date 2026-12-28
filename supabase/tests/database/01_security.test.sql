-- Security: cross-user isolation, anonymous rejection, cross-owner references, RPC authorization,
-- function hardening, storage ownership, audit content.
begin;
set search_path = public, extensions, tests;
select plan(35);
select tests.share_tap();

select tests.create_user('alice');
select tests.create_user('bob');
select tests.clock('2026-06-10 09:00+00');

-- Alice creates knowledge, a source, a chunk, a link and a proposal.
select tests.as_user('alice');
create temp table a on commit drop as
  select * from public.create_memory('project', 'Graduation project', 'Semantic search over Arabic references', '2026-06-01');
create temp table a2 on commit drop as
  select * from public.create_memory('skill', 'pgvector', 'Vector search in Postgres', '2026-06-01');
insert into public.sources (kind, title, mime, sha256) values ('note', 'Planning note', 'text/plain', repeat('a', 64));
insert into public.source_chunks (source_id, idx, content, char_start, char_end)
  select id, 0, 'We need pgvector for semantic search', 0, 36 from public.sources;
select public.create_link((select memory_id from a), (select memory_id from a2), 'requires_skill', 'Search needs vectors');
insert into public.review_batches (origin, title) values ('inbox', 'Notes');
insert into public.proposals (batch_id, type, payload, origin)
  select id, 'memory', '{"kind":"idea","title":"x","content":"y"}', 'inbox' from public.review_batches;
reset role;
grant select on a, a2 to authenticated, anon;

-- ── Bob sees nothing of Alice's ─────────────────────────────────────────────
select tests.as_user('bob');
select is((select count(*)::int from public.memories), 0, 'bob cannot see alice''s memories');
select is((select count(*)::int from public.memory_versions), 0, 'bob cannot see alice''s versions');
select is((select count(*)::int from public.memory_links), 0, 'bob cannot see alice''s links');
select is((select count(*)::int from public.sources), 0, 'bob cannot see alice''s sources');
select is((select count(*)::int from public.source_chunks), 0, 'bob cannot see alice''s chunks');
select is((select count(*)::int from public.proposals), 0, 'bob cannot see alice''s proposals');
select is((select count(*)::int from public.knowledge_at()), 0, 'knowledge_at returns only own knowledge');
select is((select count(*)::int from public.search_knowledge('semantic')), 0, 'search returns only own knowledge');
select throws_ok(
  $$select public.record_change((select memory_id from a), 'update', 't', 'c', '2026-07-01', null, 'r')$$,
  'P0002', null, 'bob cannot change alice''s memory');
select is(public.delete_memory((select memory_id from a)), false, 'bob cannot delete alice''s memory');
select throws_ok(
  $$select public.approve_proposal((select id from public.proposals limit 1))$$,
  'P0002', null, 'bob cannot approve a proposal he cannot see');
select throws_ok(
  $$select public.create_link((select memory_id from a), (select memory_id from a2), 'relates_to', 'x')$$,
  'P0002', null, 'bob cannot link alice''s memories');

-- ── Cross-owner references are impossible, even with crafted rows ───────────
select throws_ok(
  $$insert into public.memory_versions (memory_id, title, content, change_type, valid_from)
    values ((select memory_id from a), 't', 'c', 'create', '2026-06-01')$$,
  '23503', null, 'bob cannot attach a version to alice''s memory (composite FK)');
create temp table b on commit drop as select * from public.create_memory('idea', 'Bob idea', 'Mine');
select throws_ok(
  format($$insert into public.memory_links (from_memory_id, to_memory_id, relation_type, reason, valid_from)
           values (%L, %L, 'relates_to', 'x', '2026-06-01')$$, (select memory_id from b), (select memory_id from a)),
  '23503', null, 'bob cannot link his memory to alice''s (composite FK)');
select throws_ok(
  format($$insert into public.evidence (subject_version_id, cited_version_id, quote)
           values (%L, %L, 'q')$$, (select version_id from b), (select version_id from a)),
  '23503', null, 'bob cannot cite alice''s version as evidence');
reset role;
select throws_ok(
  format($$insert into public.memory_versions (user_id, memory_id, title, content, change_type, valid_from)
           values (%L, %L, 't', 'c', 'create', '2026-06-01')$$, tests.uid('bob'), (select memory_id from a)),
  '23503', null, 'even a privileged writer cannot create a cross-owner version');
select tests.as_user('bob');
select throws_ok(
  format($$insert into public.memories (user_id, kind) values (%L, 'idea')$$, tests.uid('alice')),
  '42501', null, 'bob cannot insert rows owned by alice (RLS with check)');

-- ── Anonymous access is rejected everywhere ─────────────────────────────────
reset role;
select tests.as_anon();
select throws_ok($$select count(*) from public.memories$$, '42501', null, 'anon cannot read memories');
select throws_ok($$select count(*) from public.sources$$, '42501', null, 'anon cannot read sources');
select throws_ok($$select * from public.knowledge_at()$$, '42501', null, 'anon cannot call knowledge_at');
select throws_ok($$select * from public.create_memory('idea', 't', 'c')$$, '42501', null, 'anon cannot call create_memory');
select throws_ok($$select public.approve_proposal(gen_random_uuid())$$, '42501', null, 'anon cannot call approve_proposal');
reset role;

select is(
  (select array_agg(p.proname::text order by p.proname::text) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private') and has_function_privilege('anon', p.oid, 'execute')),
  array['mcp_changes', 'mcp_exchange', 'mcp_fetch', 'mcp_forget', 'mcp_propose', 'mcp_refresh', 'mcp_search', 'mcp_status'],
  'anon can execute only the outside-access functions, each of which needs a token');
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private') and not coalesce(p.proconfig @> array['search_path=""'], false)),
  0, 'every public/private function pins search_path to empty');
select is(
  (select array_agg(p.proname::text order by p.proname::text) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef),
  array['apply_proposal', 'approve_batch', 'approve_proposal', 'audit', 'claim_secret_refresh', 'claim_sync', 'connection_secret', 'delete_account', 'demo_conflict_kind_on_insert',
        'disconnect_connection', 'finish_sync', 'forget_connection_links', 'handle_new_user',
        'mcp_changes', 'mcp_consent', 'mcp_exchange', 'mcp_fetch', 'mcp_forget', 'mcp_propose', 'mcp_refresh', 'mcp_search', 'mcp_status', 'on_chunk_removed', 'on_council_session_removed', 'on_link_removed', 'on_source_removed', 'on_version_removed', 'redact_dependents',
        'reject_batch', 'reject_proposal', 'reset_demo', 'revoke_mcp_grant', 'save_connection', 'seed_demo', 'set_mcp_scopes', 'swap_connection_secret'],
  'SECURITY DEFINER is limited to the justified, documented set');
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')),
  0, 'clients cannot call private SECURITY DEFINER functions directly');
select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  0, 'RLS is enabled on every public table');

-- ── Clock, audit and proposals cannot be forged by clients ──────────────────
select tests.as_user('alice');
select throws_ok($$insert into private.clock values (true, '2000-01-01')$$, '42501', null, 'clients cannot set the system clock');
select throws_ok($$insert into public.audit_log (user_id, action, target_type) values (auth.uid(), 'x', 'y')$$,
  '42501', null, 'clients cannot write the audit log');
select throws_ok($$update public.proposals set status = 'approved'$$, '42501', null,
  'clients cannot flip proposal status directly');
select ok((select count(*) > 0 from public.audit_log), 'alice''s actions are audited');
reset role;
select is(
  (select array_agg(column_name::text order by column_name) from information_schema.columns
   where table_schema = 'public' and table_name = 'audit_log'),
  array['action', 'created_at', 'id', 'target_id', 'target_type', 'user_id'],
  'audit_log has no content columns');

-- ── Storage: private bucket, own folder only ────────────────────────────────
select tests.as_user('alice');
select lives_ok(format($$insert into storage.objects (bucket_id, name) values ('sources', '%s/plan.txt')$$, tests.uid('alice')),
  'alice can upload into her own folder');
select throws_ok(format($$insert into storage.objects (bucket_id, name) values ('sources', '%s/x.txt')$$, tests.uid('bob')),
  '42501', null, 'alice cannot upload into bob''s folder');
reset role;
select tests.as_user('bob');
select is((select count(*)::int from storage.objects), 0, 'bob cannot list alice''s stored files');
reset role;

select * from finish();
rollback;
