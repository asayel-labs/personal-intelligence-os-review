-- Demo conflict kinds: the seeded demo contradictions get the fixture's kinds, only in demo
-- accounts; other accounts and explicit kinds are untouched; clients can still flag conflicts.
begin;
set search_path = public, extensions, tests;
select plan(12);
select tests.share_tap();
select tests.unfreeze();
select tests.create_user('demo');
select tests.create_user('normal');
update public.profiles set is_demo = true where user_id = tests.uid('demo');

select private.seed_demo(tests.uid('demo'));

select is(
  (select jsonb_object_agg(k, n) from (select coalesce(kind::text, 'none') k, count(*)::int n from public.conflicts
     where user_id = tests.uid('demo') and relation = 'contradicts' group by 1) s),
  '{"logical": 4, "temporal": 1, "decision": 2, "goal_tension": 2}'::jsonb,
  'every seeded contradiction gets its fixture kind (4 logical, 1 temporal, 2 decision, 2 goal tension)');
select is((select count(*)::int from public.conflicts where user_id = tests.uid('demo') and relation <> 'contradicts' and kind is not null),
  0, 'non-contradictions (duplicates) keep no kind');
select is((select kind::text from public.conflicts where user_id = tests.uid('demo')
             and explanation like 'قرار الاستمرار في العمل الحر%'), 'goal_tension',
  'keep freelancing vs the stable-income goal is a goal tension, not a contradiction');
select is((select kind::text from public.conflicts where user_id = tests.uid('demo')
             and explanation like 'الموعد المسجّل 15 ديسمبر%'), 'logical', 'the deadline correction is a logical contradiction');

-- A normal account: the same explanation text gets no kind, and flagging still works for clients.
select tests.as_user('normal');
create temp table nm on commit drop as
  select (select version_id from public.create_memory('fact', 'Deadline', 'Due 15 December.', '2026-06-01')) as a,
         (select version_id from public.create_memory('fact', 'Reminder', 'Due 8 December.', '2026-08-01')) as b;
select lives_ok($$select public.flag_conflict((select a from nm), (select b from nm), 'contradicts',
  'الموعد المسجّل 15 ديسمبر، والمشرفة تقول 8 ديسمبر.', 'on_write')$$, 'a client can still flag a conflict (trigger needs no client privilege)');
select is((select kind from public.conflicts where user_id = tests.uid('normal')), null,
  'a non-demo account is never classified from the fixture');
select throws_ok($$select private.demo_conflict_kind('x')$$, '42501', null, 'clients cannot call the private kind map');
select throws_ok($$select private.demo_conflict_kind_on_insert()$$, '42501', null, 'clients cannot call the trigger function');
reset role;

-- A demo account: an explicit kind wins, and unknown explanations stay unclassified.
select tests.as_user('demo');
create temp table dm on commit drop as
  select (select version_id from public.create_memory('fact', 'A', 'Text A.', '2026-11-01')) as a,
         (select version_id from public.create_memory('fact', 'B', 'Text B.', '2026-11-02')) as b,
         (select version_id from public.create_memory('fact', 'C', 'Text C.', '2026-11-03')) as c;
select lives_ok($$select public.flag_conflict((select a from dm), (select b from dm), 'contradicts',
  'الموعد المسجّل 15 ديسمبر، والمشرفة تقول 8 ديسمبر.', 'user', 'temporal')$$, 'demo user flags with an explicit kind');
select is((select kind::text from public.conflicts where version_a = least((select a from dm), (select b from dm))
             and version_b = greatest((select a from dm), (select b from dm))), 'temporal', 'an explicit kind is never overridden');
select lives_ok($$select public.flag_conflict((select a from dm), (select c from dm), 'contradicts', 'Something else.', 'user')$$,
  'demo user flags a new conflict without a kind');
select is((select kind from public.conflicts where version_a = least((select a from dm), (select c from dm))
             and version_b = greatest((select a from dm), (select c from dm))), null, 'a non-fixture explanation stays unclassified');
reset role;

select * from finish();
rollback;
