-- private.clock: RLS enabled, least-privilege read, private.now() unaffected, no client can
-- freeze, move or remove the system clock.
begin;
set search_path = public, extensions, tests;
select plan(17);
select tests.share_tap();
select tests.create_user('alice');

-- ── Structure ───────────────────────────────────────────────────────────────
select ok((select relrowsecurity from pg_class where oid = 'private.clock'::regclass), 'RLS is enabled on private.clock');
select is((select count(*)::int from pg_policies where schemaname = 'private' and tablename = 'clock'), 1, 'exactly one policy on private.clock');
select is((select cmd from pg_policies where schemaname = 'private' and tablename = 'clock'), 'SELECT', 'the only policy is read-only');
select ok(not has_table_privilege('anon', 'private.clock', 'SELECT'), 'anon cannot read the clock');
select ok(not has_table_privilege('authenticated', 'private.clock', 'INSERT,UPDATE,DELETE,TRUNCATE'), 'authenticated holds no write privilege on the clock');
select ok(not has_table_privilege('service_role', 'private.clock', 'INSERT,UPDATE,DELETE,TRUNCATE'), 'service_role holds no write privilege on the clock');

-- ── private.now() still works for clients, frozen or not ───────────────────
select tests.unfreeze();
select tests.as_user('alice');
select ok(private.now() between now() - interval '1 minute' and clock_timestamp() + interval '1 minute',
  'unfrozen: private.now() follows the real clock for a signed-in user');
reset role;
select tests.clock('2026-03-01 12:00+00');
select tests.as_user('alice');
select is(private.now(), '2026-03-01 12:00+00'::timestamptz, 'frozen: a signed-in user sees the frozen time through private.now()');
select is((select count(*)::int from private.clock), 1, 'the read policy exposes the single clock row to signed-in users');
create temp table m on commit drop as select * from public.create_memory('idea', 'Clock check', 'Written under a frozen clock');
select is((select sys_from from public.memory_versions where id = (select version_id from m)), '2026-03-01 12:00+00'::timestamptz,
  'writes still take system time from the clock');

-- ── No client can control the clock ─────────────────────────────────────────
select throws_ok($$insert into private.clock values (true, '2000-01-01') on conflict do nothing$$, '42501', null, 'authenticated cannot insert a clock row');
select throws_ok($$update private.clock set frozen_at = '2000-01-01'$$, '42501', null, 'authenticated cannot move the clock');
select throws_ok($$delete from private.clock$$, '42501', null, 'authenticated cannot unfreeze (delete) the clock');
select throws_ok($$truncate private.clock$$, '42501', null, 'authenticated cannot truncate the clock');
reset role;
select tests.as_anon();
select throws_ok($$select * from private.clock$$, '42501', null, 'anon cannot read the clock');
reset role;
select tests.as_service();
select throws_ok($$update private.clock set frozen_at = '2000-01-01'$$, '42501', null, 'service_role cannot move the clock');
reset role;
select is((select frozen_at from private.clock), '2026-03-01 12:00+00'::timestamptz, 'the clock is unchanged after all attempts');

select * from finish();
rollback;
