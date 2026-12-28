-- Conflict kinds: stored with contradicts only, immutable, optional for older callers.
begin;
set search_path = public, extensions, tests;
select plan(10);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');

select tests.as_user('noura');
create temp table m on commit drop as
  select (select version_id from public.create_memory('goal', 'Savings', 'Save 30k by December 2027.', '2026-10-01')) as goal,
         (select version_id from public.create_memory('decision', 'Laptop', 'Buy a laptop in instalments.', '2026-12-01')) as buy,
         (select version_id from public.create_memory('fact', 'Car', 'My only car is a Camry.', '2026-11-01')) as car,
         (select version_id from public.create_memory('fact', 'Car (old note)', 'My only car is an Elantra.', '2026-09-01')) as car2;
reset role;
grant select on m to authenticated;

select tests.as_user('noura');
create temp table c on commit drop as
  select public.flag_conflict((select buy from m), (select goal from m), 'contradicts', 'The instalments work against the savings goal.', 'on_write', 'goal_tension') as id;
select is((select kind::text from public.conflicts where id = (select id from c)), 'goal_tension', 'the kind is stored');
select lives_ok($$select public.flag_conflict((select car from m), (select car2 from m), 'contradicts', 'Two different cars.', 'dream')$$,
  'older callers without a kind still work');
select is((select kind from public.conflicts where version_a = least((select car from m), (select car2 from m))), null, 'and store no kind');
select throws_ok($$select public.flag_conflict((select car from m), (select goal from m), 'refines', 'x', 'user', 'logical')$$,
  '22023', 'only a contradicts conflict has a kind', 'a kind on a non-contradiction is refused');
select throws_ok($$insert into public.conflicts (version_a, version_b, relation, explanation, detected_by, kind)
                   select least(car, goal), greatest(car, goal), 'duplicates', 'x', 'user', 'temporal' from m$$,
  '23514', null, 'the table check refuses it on a direct insert too');
select throws_ok(format('update public.conflicts set kind = %L where id = %L', 'logical', (select id from c)),
  '42501', null, 'the kind cannot be changed by the owner');
select lives_ok(format($q$select public.resolve_conflict(%L, 'dismissed', 'Accepted trade-off')$q$, (select id from c)),
  'a typed conflict is resolved like any other');
select is((select kind::text from public.conflicts where id = (select id from c)), 'goal_tension', 'resolution keeps the kind');
reset role;

select tests.as_user('omar');
select is((select count(*)::int from public.conflicts), 0, 'another user sees none of noura''s typed conflicts');
select throws_ok(format('select public.flag_conflict(%L, %L, ''contradicts'', ''x'', ''user'', ''logical'')', (select car from m), (select goal from m)),
  '23503', null, 'another user cannot flag noura''s versions (same-owner FK)');
reset role;

select * from finish();
rollback;
