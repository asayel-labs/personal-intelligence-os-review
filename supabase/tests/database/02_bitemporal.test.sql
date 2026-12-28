-- Bitemporal memory: create, update, retroactive correction, retraction, merge, snapshots,
-- both Time Travel modes, temporal leakage, invalid intervals, immutability, comparison.
-- Fixture (synthetic persona "Noura"; all system times frozen, UTC):
--   2026-06-10  create "stack"     = Firebase          valid from 2026-06-01
--   2026-07-02  create "deadline"  = 15 December       valid from 2026-06-01
--   2026-08-18  CORRECT "deadline" = 8 December        valid from 2026-06-01 (record was wrong)
--   2026-09-14  UPDATE  "stack"    = Supabase+pgvector valid from 2026-09-01 (world changed)
begin;
set search_path = public, extensions, tests;
select plan(47);
select tests.share_tap();
select tests.create_user('noura');

select tests.clock('2026-06-10 09:00+00');
select tests.as_user('noura');
create temp table stack on commit drop as
  select * from public.create_memory('project', 'Graduation project stack', 'Firebase for auth and data.', '2026-06-01');
reset role; grant select on stack to authenticated;

select tests.clock('2026-07-02 09:00+00');
select tests.as_user('noura');
create temp table deadline on commit drop as
  select * from public.create_memory('goal', 'Thesis deadline', 'Submit by 15 December.', '2026-06-01');
reset role; grant select on deadline to authenticated;

select tests.clock('2026-08-18 09:00+00');
select tests.as_user('noura');
select isnt(
  public.record_change((select memory_id from deadline), 'correct', 'Thesis deadline', 'Submit by 8 December.',
                       '2026-06-01', null, 'I misread the schedule; it was 8 December all along.'),
  null, 'retroactive correction recorded');
reset role;

select tests.clock('2026-09-14 09:00+00');
select tests.as_user('noura');
select isnt(
  public.record_change((select memory_id from stack), 'update', 'Graduation project stack', 'Supabase with pgvector.',
                       '2026-09-01', null, 'Needed vector search and SQL.'),
  null, 'update (world changed) recorded');
reset role;
select tests.clock('2026-12-01 09:00+00');
select tests.as_user('noura');

-- ── History is preserved, never overwritten ─────────────────────────────────
select is((select count(*)::int from public.memory_history((select memory_id from stack))), 3,
  'stack: original + carried remainder + new version');
select results_eq(
  $$select change_type::text, content, valid_from, valid_to, sys_from, sys_to
    from public.memory_history((select memory_id from stack)) order by version_no$$,
  $$values ('create', 'Firebase for auth and data.', '2026-06-01 00:00+00'::timestamptz, null::timestamptz, '2026-06-10 09:00+00'::timestamptz, '2026-09-14 09:00+00'::timestamptz),
           ('carry',  'Firebase for auth and data.', '2026-06-01 00:00+00', '2026-09-01 00:00+00', '2026-09-14 09:00+00', null),
           ('update', 'Supabase with pgvector.',     '2026-09-01 00:00+00', null, '2026-09-14 09:00+00', null)$$,
  'stack history: v1 closed in system time at the update; its pre-update period is carried forward');
select results_eq(
  $$select change_type::text, content, sys_to from public.memory_history((select memory_id from deadline)) order by version_no$$,
  $$values ('create', 'Submit by 15 December.', '2026-08-18 09:00+00'::timestamptz),
           ('correct', 'Submit by 8 December.', null::timestamptz)$$,
  'correction keeps what was previously believed (closed, not edited)');
select is((select change_reason from public.memory_history((select memory_id from deadline)) where version_no = 2),
  'I misread the schedule; it was 8 December all along.', 'the reason for the change is kept');

-- ── Time Travel mode 1: as recorded on t  = knowledge_at(t, t) ───────────────
select is((select content from public.knowledge_at('2026-08-01', '2026-08-01') where memory_id = (select memory_id from deadline)),
  'Submit by 15 December.', 'as recorded on 1 Aug: the (wrong) belief held then');
select is((select content from public.knowledge_at('2026-08-01', '2026-08-01') where memory_id = (select memory_id from stack)),
  'Firebase for auth and data.', 'as recorded on 1 Aug: Firebase');
select is((select content from public.knowledge_at('2026-10-01', '2026-10-01') where memory_id = (select memory_id from stack)),
  'Supabase with pgvector.', 'as recorded on 1 Oct: Supabase');

-- ── Time Travel mode 2: as it was true on t (current knowledge) = knowledge_at(now, t) ──
select is((select content from public.knowledge_at(null, '2026-08-01') where memory_id = (select memory_id from deadline)),
  'Submit by 8 December.', 'as valid on 1 Aug (known now): the corrected deadline');
select is((select content from public.knowledge_at(null, '2026-08-01') where memory_id = (select memory_id from stack)),
  'Firebase for auth and data.', 'as valid on 1 Aug (known now): Firebase was true then');
select is((select content from public.knowledge_at(null, null) where memory_id = (select memory_id from stack)),
  'Supabase with pgvector.', 'current knowledge: Supabase');
select is((select count(*)::int from public.knowledge_at(null, null)), 2, 'exactly one current version per memory at a point');

-- ── Temporal leakage ────────────────────────────────────────────────────────
select is((select count(*)::int from public.knowledge_at('2026-06-05', '2026-06-05')), 0,
  'nothing is visible before it was recorded (stack recorded 10 Jun)');
select is((select count(*)::int from public.knowledge_at('2026-07-01', '2026-07-01') where memory_id = (select memory_id from deadline)), 0,
  'deadline invisible as recorded on 1 Jul (recorded 2 Jul) even though valid from 1 Jun');
select is((select count(*)::int from public.knowledge_at('2026-09-10', '2026-09-10') where content like 'Supabase%'), 0,
  'as recorded on 10 Sep: the update (recorded 14 Sep) is not visible, although valid from 1 Sep');
select is((select count(*)::int from public.search_knowledge('pgvector', null, '2026-08-01', '2026-08-01')), 0,
  'search as of 1 Aug cannot find text recorded later');
select is((select count(*)::int from public.search_knowledge('Firebase', null, '2026-08-01', '2026-08-01')), 1,
  'search as of 1 Aug finds what was known then');
select is((select count(*)::int from public.search_knowledge('Firebase')), 0,
  'current search does not return superseded/no-longer-valid content');

-- ── Invalid intervals & immutability ────────────────────────────────────────
select throws_ok($$select public.create_memory('idea', 't', 'c', '2026-06-01', '2026-06-01')$$, '22023', null,
  'empty interval [t, t) is rejected');
select throws_ok($$select public.create_memory('idea', 't', 'c', '2026-06-02', '2026-06-01')$$, '22023', null,
  'reversed interval is rejected');
select throws_ok($$select public.create_memory('idea', 't', 'c', '-infinity')$$, '22023', null,
  'non-finite valid_from is rejected');
select throws_ok($$select public.record_change((select memory_id from stack), 'update', 't', 'c', '2026-10-01', null, '')$$,
  '22023', null, 'a change without a reason is rejected');
select throws_ok($$select public.record_change((select memory_id from stack), 'create', 't', 'c', '2026-10-01', null, 'r')$$,
  '22023', null, 'record_change only accepts update/correct/retract');
select throws_ok($$update public.memory_versions set content = 'tampered' where memory_id = (select memory_id from stack)$$,
  '42501', null, 'clients cannot edit version content');
select throws_ok($$insert into public.memory_versions (memory_id, title, content, change_type, valid_from, sys_from)
                   values ((select memory_id from stack), 't', 'c', 'create', '2026-01-01', '2000-01-01')$$,
  '42501', null, 'clients cannot choose system time');
reset role;
select throws_ok($$update public.memory_versions set content = 'tampered' where memory_id = (select memory_id from stack)$$,
  '42501', 'version content is immutable; record a new version instead', 'even a privileged writer cannot edit content');
select throws_ok($$insert into public.memory_versions (user_id, memory_id, title, content, change_type, valid_from)
                   values (tests.uid('noura'), (select memory_id from stack), 't', 'c', 'update', '2026-10-01')$$,
  '23P01', null, 'overlapping valid × system periods for one memory are impossible (exclusion constraint)');
select lives_ok($$insert into public.memory_versions (user_id, memory_id, title, content, change_type, valid_from, valid_to, sys_from)
                  values (tests.uid('noura'), (select memory_id from stack), 't', 'c', 'update', '2020-01-01', '2020-02-01', '1999-01-01')$$,
  'a non-overlapping insert by a privileged writer is allowed …');
select is((select sys_from from public.memory_versions where valid_from = '2020-01-01'), '2026-12-01 09:00+00'::timestamptz,
  '… but its system time is forced to the clock (no backdating)');
select tests.as_user('noura');
select throws_ok($$update public.memory_versions set sys_to = '1990-01-01' where valid_from = '2020-01-01'$$,
  '23514', null, 'a client-supplied sys_to is replaced by the clock; closing at the instant of recording is rejected');
reset role; select tests.clock('2026-12-01 10:00+00'); select tests.as_user('noura');
select lives_ok($$update public.memory_versions set sys_to = '1990-01-01' where valid_from = '2020-01-01'$$,
  'closing a version later is a permitted transition …');
select is((select sys_to from public.memory_versions where valid_from = '2020-01-01'), '2026-12-01 10:00+00'::timestamptz,
  '… and the backdated sys_to the client asked for was replaced by the clock');

-- ── Optimistic concurrency token ────────────────────────────────────────────
select throws_ok($$select public.record_change((select memory_id from stack), 'update', 't', 'c', '2026-11-01', null, 'r', p_expected_version => 1)$$,
  '40001', null, 'stale expected version is rejected');

-- ── Retraction ──────────────────────────────────────────────────────────────
reset role; select tests.clock('2026-12-02 09:00+00'); select tests.as_user('noura');
select isnt(public.record_change((select memory_id from stack), 'retract', null, null, '2026-10-05', null, 'Project paused.'),
  null, 'retraction recorded');
select is((select count(*)::int from public.knowledge_at(null, '2026-10-07') where memory_id = (select memory_id from stack)), 0,
  'retracted period has no current knowledge');
select is((select content from public.knowledge_at(null, '2026-09-15') where memory_id = (select memory_id from stack)),
  'Supabase with pgvector.', 'the period before the retraction is kept');
select is((select content from public.knowledge_at('2026-12-01 12:00', '2026-10-07') where memory_id = (select memory_id from stack)),
  'Supabase with pgvector.', 'as recorded before the retraction, it was still believed');
select throws_ok($$select public.record_change((select memory_id from stack), 'retract', null, null, '2026-10-06', null, 'again')$$,
  '22023', null, 'retracting an already-retracted period is rejected');

-- ── Merge duplicates ────────────────────────────────────────────────────────
reset role; select tests.clock('2026-12-03 09:00+00'); select tests.as_user('noura');
create temp table nlp on commit drop as select * from public.create_memory('skill', 'Arabic NLP', 'Intermediate.', '2026-06-05');
create temp table dup on commit drop as select * from public.create_memory('skill', 'Arabic language processing', 'Intermediate.', '2026-06-05');
select public.create_link((select memory_id from deadline), (select memory_id from dup), 'requires_skill', 'Thesis needs it');
reset role; select tests.clock('2026-12-04 09:00+00'); select tests.as_user('noura');
select is(public.merge_memories((select memory_id from nlp), (select memory_id from dup), 'Same skill, two names'),
  (select memory_id from nlp), 'merge returns the surviving memory');
select is((select status::text from public.memories where id = (select memory_id from dup)), 'merged', 'duplicate marked merged');
select is((select count(*)::int from public.knowledge_at(null, null) where memory_id = (select memory_id from dup)), 0,
  'merged memory no longer current');
select is((select count(*)::int from public.knowledge_at('2026-12-03 12:00', '2026-12-03 12:00') where memory_id = (select memory_id from dup)), 1,
  'before the merge it is still visible as recorded');
select is((select count(*)::int from public.links_at() where to_memory_id = (select memory_id from nlp) and relation_type = 'requires_skill'), 1,
  'links were re-pointed to the survivor');
select throws_ok($$select public.record_change((select memory_id from dup), 'update', 't', 'c', '2026-12-01', null, 'r')$$,
  '55000', null, 'a merged memory cannot be changed');

-- ── Comparison ──────────────────────────────────────────────────────────────
select is((public.compare_versions(
    (select version_id from public.memory_history((select memory_id from deadline)) where version_no = 1),
    (select version_id from public.memory_history((select memory_id from deadline)) where version_no = 2)) ->> 'content_changed')::boolean,
  true, 'compare_versions reports the content change');
select results_eq(
  $$select change, count(*)::int from public.diff_snapshots('2026-08-01', '2026-08-01', '2026-12-01 10:00', '2026-12-01 10:00') group by change order by change$$,
  $$values ('changed', 2)$$,
  'snapshot diff 1 Aug → 1 Dec: stack and deadline changed');

select * from finish();
rollback;
