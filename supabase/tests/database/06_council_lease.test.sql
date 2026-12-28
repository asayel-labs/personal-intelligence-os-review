-- Council run lease: one runner per session, database time, owner-only, finished sessions refuse.
begin;
set search_path = public, extensions, tests;
select plan(14);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');

select tests.clock('2026-10-01 09:00+00');
select tests.as_user('noura');
insert into public.council_sessions (question) values ('Take the Riyadh offer?');
create temp table s on commit drop as select id from public.council_sessions;
grant all on s to public;

-- ── Claim / contend / release ───────────────────────────────────────────────
create temp table l1 on commit drop as select public.claim_council_run((select id from s)) as token;
grant all on l1 to public;
select isnt((select token from l1), null, 'the owner can claim a runnable session');
select is((select run_lease_until from public.council_sessions), '2026-10-01 09:05:30+00'::timestamptz,
  'the lease ends at database time + 330 s by default');
select is(public.claim_council_run((select id from s)), null, 'a second claim while the lease is live gets nothing');

update public.council_sessions set run_lease = null, run_lease_until = null
  where id = (select id from s) and run_lease = (select token from l1);
select is((select run_lease from public.council_sessions), null, 'the holder releases its own lease by token');
select isnt(public.claim_council_run((select id from s)), null, 'after release the session can be claimed again');

-- ── Expiry uses database time, not the caller's ─────────────────────────────
reset role; select tests.clock('2026-10-01 09:05:00+00'); select tests.as_user('noura');
select is(public.claim_council_run((select id from s)), null, 'a lease is still held before it expires');
reset role; select tests.clock('2026-10-01 09:06:00+00'); select tests.as_user('noura');
select isnt(public.claim_council_run((select id from s), 60), null, 'an expired lease can be taken over');

-- ── Argument bounds ─────────────────────────────────────────────────────────
select throws_ok($$select public.claim_council_run((select id from s), 5)$$, '22023', null, 'a lease shorter than 30 s is refused');
select throws_ok($$select public.claim_council_run((select id from s), 3600)$$, '22023', null, 'a lease longer than 15 min is refused');

-- ── Lease columns are a pair ────────────────────────────────────────────────
select throws_ok($$update public.council_sessions set run_lease_until = null where id = (select id from s)$$,
  '23514', null, 'a token without an expiry is rejected');

-- ── Isolation: another user cannot claim or see it ──────────────────────────
reset role; select tests.clock('2026-10-01 10:00+00'); select tests.as_user('omar');
select is(public.claim_council_run((select id from s)), null, 'another user cannot claim the session');
reset role; select tests.as_user('noura');
select isnt((select run_lease_until from public.council_sessions), '2026-10-01 10:05:30+00'::timestamptz,
  '… and their attempt did not touch it');

-- ── Finished sessions cannot be claimed ─────────────────────────────────────
update public.council_sessions set status = 'decided', decided_at = private.now(), run_lease = null, run_lease_until = null;
select is(public.claim_council_run((select id from s)), null, 'a decided session cannot be claimed');

-- ── anon has no access ──────────────────────────────────────────────────────
reset role;
select ok(not has_function_privilege('anon', 'public.claim_council_run(uuid, integer)', 'EXECUTE'), 'anon cannot execute the claim');

select * from finish();
rollback;
