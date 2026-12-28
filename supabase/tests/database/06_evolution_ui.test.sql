-- Invariants the Evolution UI (2.4) relies on. No schema change: these pin the
-- behaviour of existing RPCs that lib/memory/timeline.ts and lib/memory/conflicts.ts mirror.
begin;
set search_path = public, extensions, tests;
select plan(12);
select tests.share_tap();
select tests.create_user('noura');

-- J2 fixture: v1 created on 1 Jun; on 2 Sep the stack is updated from 1 Sep; on 5 Oct v2 is corrected.
select tests.clock('2026-06-01 09:00+00'); select tests.as_user('noura');
create temp table m on commit drop as
  select * from public.create_memory('project', 'Graduation project stack', 'We use Firebase for the backend.', '2026-06-01');
create temp table other on commit drop as
  select * from public.create_memory('memory', 'Old note', 'The graduation backend runs on Firebase auth.', '2026-05-01');
reset role; grant select on m, other to authenticated;
select tests.clock('2026-09-02 10:00+00'); select tests.as_user('noura');
select public.record_change((select memory_id from m), 'update', 'Graduation project stack', 'We moved the backend to Supabase.',
  '2026-09-01', null, 'Supabase has pgvector', null, null, 1);
reset role; select tests.clock('2026-10-05 08:00+00'); select tests.as_user('noura');
select public.record_change((select memory_id from m), 'correct', 'Graduation project stack', 'We moved the backend to Supabase with pgvector.',
  '2026-09-01', null, 'Missing detail', null, null, 3);

create temp table h on commit drop as select * from public.memory_history((select memory_id from m));

-- closedBy(): a closed version's sys_to is the sys_from of the non-carry version that closed it.
select is((select sys_to from h where version_no = 1), (select sys_from from h where version_no = 3),
  'v1 is closed at the instant v3 (update) was recorded');
select is((select sys_from from h where version_no = 2), (select sys_from from h where version_no = 3),
  'the carry re-assertion (written first, v2) shares that instant');
select is((select change_type::text from h where version_no = 2), 'carry', 'v2 is the carry');
select is((select sys_to from h where version_no = 3), (select sys_from from h where version_no = 4),
  'v3 is closed at the instant of the correction v4');
select is((select count(*)::int from h where change_type <> 'carry' and sys_from = (select sys_to from h where version_no = 3)), 1,
  'exactly one user change per write instant');

-- currentVersions(): two current versions covering different valid periods.
select is((select array_agg(version_no order by valid_from) from h where sys_to is null and not retracted and redacted_at is null),
  array[2, 4], 'current versions: carry for [1 Jun, 1 Sep) and the correction from 1 Sep');

-- visibleAt(): the same points as tests/unit/evolution.test.ts.
select is((select version_no from public.knowledge_at('2026-08-01 23:59:59.999+00', '2026-08-01 23:59:59.999+00') k where k.memory_id = (select memory_id from m)),
  1, 'recorded on 1 Aug: v1');
select is((select version_no from public.knowledge_at('2026-09-20 23:59:59.999+00', '2026-09-20 23:59:59.999+00') k where k.memory_id = (select memory_id from m)),
  3, 'recorded on 20 Sep: v3 (before the correction)');
select is((select version_no from public.knowledge_at(null, '2026-09-20 23:59:59.999+00') k where k.memory_id = (select memory_id from m)),
  4, 'valid on 20 Sep as known now: v4');

-- candidateQuery(): words joined with "or" find a candidate sharing one word (lexical, no embedding).
select ok(exists(
  select 1 from public.search_knowledge('pgvector or supabase or graduation or backend', null, null, null, 15) s
  where s.memory_id = (select memory_id from other)), 'an "or" query surfaces the old note as a candidate');

-- Change feed filter (carry excluded) and redaction marker kept in history.
select is((select count(*)::int from public.memory_versions v where v.memory_id = (select memory_id from m) and v.change_type <> 'carry'),
  3, 'feed shows create, update, correct — not the carry');
select public.redact_version((select version_id from h where version_no = 3));
select ok((select content is null and redacted_at is not null from public.memory_history((select memory_id from m)) x where x.version_no = 3),
  'a redacted version stays in history without content');

select * from finish();
rollback;
