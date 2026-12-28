-- Conflicts; deletion & redaction including derived content; account deletion; bounded council.
begin;
set search_path = public, extensions, tests;
select plan(32);
select tests.share_tap();
select tests.create_user('noura');

select tests.clock('2026-09-01 09:00+00');
select tests.as_user('noura');
create temp table m1 on commit drop as select * from public.create_memory('project', 'Stack', 'Supabase with pgvector.', '2026-09-01');
create temp table m2 on commit drop as select * from public.create_memory('document', 'Old README', 'We use Firebase.', '2026-08-20');
insert into public.sources (kind, title, mime, sha256, storage_path)
  values ('upload', 'Private diary', 'text/plain', repeat('c', 64), 'noura/diary.txt');
insert into public.source_chunks (source_id, idx, content, char_start, char_end, embedding)
  select id, 0, 'Sensitive diary sentence about the clinic.', 0, 44, tests.onehot(3) from public.sources;
reset role;
grant select on m1, m2 to authenticated;

-- ── Conflicts ───────────────────────────────────────────────────────────────
select tests.clock('2026-09-02 09:00+00'); select tests.as_user('noura');
create temp table c on commit drop as
  select public.flag_conflict((select version_id from m1), (select version_id from m2), 'contradicts',
                              'README says Firebase; current stack is Supabase.', 'on_write') as id;
select is(public.flag_conflict((select version_id from m2), (select version_id from m1), 'contradicts', 'dup', 'dream'),
  (select id from c), 'flagging the same pair (either order) returns the same conflict');
select is((select status::text from public.conflicts), 'open', 'conflict starts open');
select is((select count(*)::int from public.knowledge_at() ), 2, 'a conflict never changes knowledge by itself');
reset role; select tests.clock('2026-09-03 09:00+00'); select tests.as_user('noura');
select lives_ok($$select public.resolve_conflict((select id from c), 'resolved', 'README is outdated')$$, 'user resolves the conflict');
select is((select resolved_at from public.conflicts), '2026-09-03 09:00+00'::timestamptz, 'resolution time is system-stamped');
select throws_ok($$select public.resolve_conflict((select id from c), 'dismissed')$$, '42501', null, 'a resolved conflict cannot be re-decided');
select ok(exists(select 1 from public.audit_log where target_type = 'conflicts' and action = 'resolved'), 'resolution is audited');

-- ── Derived content that depends on m1 ──────────────────────────────────────
insert into public.conversations (title) values ('Stack question');
insert into public.messages (conversation_id, role, content, claims, retrieval)
  select id, 'assistant', 'Your stack is Supabase with pgvector.', '[{"kind":"fact"}]',
         jsonb_build_array(jsonb_build_object('type', 'version', 'id', (select version_id from m1)))
  from public.conversations;
insert into public.messages (conversation_id, role, content)
  select id, 'assistant', 'Unrelated answer.' from public.conversations;
insert into public.evidence (subject_message_id, cited_version_id, quote)
  select m.id, (select version_id from m1), 'Supabase with pgvector.' from public.messages m where m.retrieval is not null;
insert into public.council_sessions (question, evidence_snapshot)
  values ('Keep Supabase?', jsonb_build_array(jsonb_build_object('type', 'version', 'id', (select version_id from m1))));
insert into public.council_turns (session_id, step, advisor, content)
  select id, 2, 'technical', '{"position":"Supabase with pgvector is fine"}' from public.council_sessions;
insert into public.review_batches (origin, title) values ('dream', 'Dream run');
insert into public.proposals (batch_id, type, payload, origin)
  select id, 'memory', '{"kind":"idea","title":"Stack idea","content":"Supabase with pgvector is great"}', 'dream' from public.review_batches;
insert into public.evidence (subject_proposal_id, cited_version_id, quote)
  select p.id, (select version_id from m1), 'Supabase with pgvector.' from public.proposals p;

-- ── Hard delete a memory ────────────────────────────────────────────────────
reset role; select tests.clock('2026-09-10 09:00+00'); select tests.as_user('noura');
select is(public.delete_memory((select memory_id from m1)), true, 'delete_memory succeeds');
select is((select count(*)::int from public.memory_versions where memory_id = (select memory_id from m1)), 0, 'all versions are gone (no history retained against an explicit deletion)');
select is((select count(*)::int from public.conflicts), 0, 'conflicts involving it are gone');
select is((select count(*)::int from public.evidence where cited_version_id = (select version_id from m1)), 0, 'evidence citing it is gone');
select is((select count(*)::int from public.messages where redacted_at is not null and content is null), 1, 'the assistant message that used it is redacted');
select is((select content from public.messages where redacted_at is null), 'Unrelated answer.', 'unrelated messages are untouched');
select is((select content from public.council_turns), '{"redacted": true}'::jsonb, 'council turns from a session that used it are redacted');
select is((select payload from public.proposals), '{"redacted": true}'::jsonb, 'a pending proposal derived from it is redacted …');
select is((select status::text from public.proposals), 'rejected', '… and can no longer be approved');
select is((select count(*)::int from public.search_knowledge('pgvector')), 0, 'its text is no longer searchable');
select ok(exists(select 1 from public.audit_log where target_id = (select memory_id from m1) and action = 'delete'), 'deletion is audited (ids only)');

-- ── Redact a single version ─────────────────────────────────────────────────
insert into public.evidence (subject_version_id, cited_version_id, quote)
  values ((select version_id from m2), (select version_id from m2), 'We use Firebase.');
select lives_ok($$select public.redact_version((select version_id from m2))$$, 'redact a version');
select results_eq($$select h.title, h.content, v.embedding is null, h.redacted_at from public.memory_history((select memory_id from m2)) h
                    join public.memory_versions v on v.id = h.version_id$$,
  $$values (null::text, null::text, true, '2026-09-10 09:00+00'::timestamptz)$$,
  'content and embedding removed; the fact that the version existed is kept');
select is((select count(*)::int from public.knowledge_at()), 0, 'redacted content is not returned as knowledge');
select is((select count(*)::int from public.evidence where quote is not null), 0, 'quotes copied from it are removed');
select throws_ok($$select public.redact_version((select version_id from m2))$$, 'P0002', null, 'redaction cannot be repeated or undone');

-- ── Delete a source (cascades to chunks, embeddings; detaches provenance) ───
create temp table m3 on commit drop as
  select * from public.create_memory('fact', 'Clinic', 'Appointment notes.', '2026-09-01', null, 'fact', null, (select id from public.sources));
insert into public.messages (conversation_id, role, content)
  select id, 'assistant', 'From your diary: …' from public.conversations;
insert into public.evidence (subject_message_id, cited_chunk_id, quote)
  select m.id, c.id, 'Sensitive diary sentence' from public.messages m, public.source_chunks c where m.content like 'From your diary%';
select is((select count(*)::int from public.source_dependents((select id from public.sources))), 1, 'dependents are listed before deleting');
select is(public.delete_source((select id from public.sources)), 'noura/diary.txt', 'delete_source returns the storage path to remove');
select is((select count(*)::int from public.source_chunks), 0, 'chunks and their embeddings are gone');
select is((select count(*)::int from public.messages where content like 'From your diary%'), 0, 'a message that cited the source is redacted');
select is((select source_id is null and source_deleted from public.memory_versions where memory_id = (select memory_id from m3)), true,
  'the approved memory survives but its provenance is marked "source deleted"');

-- ── Bounded council execution ───────────────────────────────────────────────
insert into public.council_sessions (question) values ('Second session');
select lives_ok($$insert into public.council_turns (session_id, step, advisor, content)
                  select s.id, 2, 'strategic', '{}' from public.council_sessions s, generate_series(1, 10)
                  where s.question = 'Second session'$$, 'ten turns fit the budget');
select throws_ok($$insert into public.council_turns (session_id, step, advisor, content)
                   select id, 5, 'chair', '{}' from public.council_sessions where question = 'Second session'$$,
  '54000', null, 'the eleventh LLM turn is refused by the database');
select throws_ok($$update public.council_sessions set tokens_used = token_budget + 1$$, '23514', null, 'token budget cannot be exceeded');

-- ── Account deletion removes everything ─────────────────────────────────────
reset role;
delete from auth.users where id = tests.uid('noura');
select is(
  (select sum(n)::int from (
     select count(*) n from public.memories union all select count(*) from public.memory_versions
     union all select count(*) from public.memory_links union all select count(*) from public.sources
     union all select count(*) from public.source_chunks union all select count(*) from public.evidence
     union all select count(*) from public.conflicts union all select count(*) from public.proposals
     union all select count(*) from public.review_batches union all select count(*) from public.messages
     union all select count(*) from public.conversations union all select count(*) from public.council_sessions
     union all select count(*) from public.council_turns union all select count(*) from public.dream_runs
     union all select count(*) from public.usage_events union all select count(*) from public.audit_log
     union all select count(*) from public.profiles) t),
  0, 'deleting the account leaves no row in any table (including audit)');

select * from finish();
rollback;
