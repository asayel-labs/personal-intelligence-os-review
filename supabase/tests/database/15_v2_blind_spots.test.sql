-- Decisions about blind-spot questions — ownership, guard, version proposals
-- from an answer, deletion and redaction.
begin;
set search_path = public, extensions, tests;
select plan(27);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');

select tests.as_user('noura');
select public.create_memory('goal', 'تسليم الفصل', 'قبل 15 نوفمبر 2026.', '2026-09-10');
select public.create_memory('project', 'الرسالة', 'قيد التنفيذ.', '2026-06-01');
create temp table ids on commit drop as
  select (select memory_id from public.memory_versions where title = 'تسليم الفصل') as mem,
         (select id from public.memory_versions where title = 'تسليم الفصل') as ver,
         (select memory_id from public.memory_versions where title = 'الرسالة') as proj;
grant select on ids to authenticated, anon;

-- Decide
select lives_ok($$insert into public.gap_decisions (fingerprint, gap_type, memory_id, version_id, status, question, basis, snooze_until)
  select 'deadline_passed:' || mem || ':2026-11-15', 'deadline_passed', mem, ver, 'snoozed', 'ماذا حدث؟', jsonb_build_array(jsonb_build_object('id', ver)), '2027-01-10' from ids$$, 'a question is put off');
select is((select snooze_count from public.gap_decisions), 1, 'the first delay is counted by the database');
select throws_ok($$insert into public.gap_decisions (fingerprint, gap_type, memory_id, status)
  select 'deadline_passed:' || mem || ':2026-11-15', 'deadline_passed', mem, 'dismissed' from ids$$, '23505', null, 'one decision per question');
select throws_ok($$insert into public.gap_decisions (fingerprint, gap_type, status) values ('stale:x:-', 'stale', 'snoozed')$$, '23514', null, 'a delay needs a date');
select throws_ok($$insert into public.gap_decisions (fingerprint, gap_type, status) values ('zz:x:-', 'zz', 'dismissed')$$, '23514', null, 'unknown type refused');
select throws_ok($$insert into public.gap_decisions (fingerprint, gap_type, status) values ('stale:x:-', 'stale', 'open')$$, '23514', null, 'an open question is never stored');
select lives_ok($$update public.gap_decisions set snooze_until = '2027-02-10'$$, 'put off again');
select is((select snooze_count from public.gap_decisions), 2, 'the second delay is counted');
select throws_ok($$update public.gap_decisions set snooze_count = 0$$, '42501', null, 'the count is not the client''s to set');
select throws_ok($$update public.gap_decisions set fingerprint = 'other'$$, '42501', null, 'the question of a decision cannot change');
select throws_ok($$insert into public.gap_decisions (user_id, fingerprint, gap_type, status) values (tests.uid('omar'), 'no_goal:-:-', 'no_goal', 'dismissed')$$,
  '42501', null, 'cannot write for another user');

-- An answer becomes knowledge only through approval
select lives_ok($$with b as (insert into public.review_batches (origin) values ('blind_spot') returning id)
  insert into public.proposals (batch_id, type, origin, payload)
  select b.id, 'version', 'blind_spot', jsonb_build_object('memory_id', mem, 'change_type', 'update', 'title', 'تسليم الفصل',
    'content', E'قبل 15 نوفمبر 2026.\nاكتمل في 14 نوفمبر 2026.', 'valid_from', '2026-11-14T00:00:00Z', 'reason', 'جواب', 'expected_version', 1) from b, ids$$, 'an answer is stored as a proposal');
select is((select count(*)::int from public.memory_versions where memory_id = (select mem from ids)), 1, 'nothing changes before approval');
select lives_ok($$update public.gap_decisions set status = 'answered', snooze_until = null, batch_id = (select id from public.review_batches)$$, 'the decision points at its batch');
select lives_ok($$select public.approve_batch((select id from public.review_batches))$$, 'the owner approves');
select is((select origin::text || '/' || change_type::text from public.memory_versions where memory_id = (select mem from ids) and sys_to is null and content like '%اكتمل%'),
  'blind_spot/update', 'one new version, with its origin');
select isnt((select sys_to from public.memory_versions where id = (select ver from ids)), null, 'the earlier version is closed, not edited');
select is((select applied ->> 'memory_id' from public.proposals), (select mem::text from ids), 'the proposal keeps what it created');
select lives_ok($$insert into public.gap_decisions (fingerprint, gap_type, memory_id, status, question) select 'stale:' || proj || ':-', 'stale', proj, 'dismissed', 'الرسالة؟' from ids$$, 'a second decision');
reset role;

-- Isolation
select tests.as_user('omar');
select is((select count(*)::int from public.gap_decisions), 0, 'another user sees no decisions');
select throws_ok($$insert into public.gap_decisions (fingerprint, gap_type, memory_id, status) select 'stale:' || mem || ':-', 'stale', mem, 'dismissed' from ids$$,
  '23503', null, 'cannot decide about another user''s item');
reset role;
select tests.as_anon();
select throws_ok($$select count(*) from public.gap_decisions$$, '42501', null, 'anon has no access');
reset role;

-- Redaction keeps the ids and drops the words; deletion removes the decision
select tests.as_user('noura');
select lives_ok($$select public.redact_version((select ver from ids))$$, 'the version a question rested on is redacted');
select is((select question from public.gap_decisions where gap_type = 'deadline_passed'), null, 'its question loses the words');
select is((select status from public.gap_decisions where gap_type = 'deadline_passed'), 'answered', 'and stays decided');
select lives_ok($$select public.delete_memory((select proj from ids))$$, 'the item of a decision is deleted');
select is((select count(*)::int from public.gap_decisions where gap_type = 'stale'), 0, 'the decision goes with it');
reset role;
select * from finish();
rollback;
