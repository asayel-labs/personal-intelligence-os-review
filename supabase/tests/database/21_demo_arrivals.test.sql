-- Demo arrivals: "Reset demo" adds what outside assistants sent, only in a demo account, and leaves the clock alone.
begin;
set search_path = public, extensions, tests;
select plan(11);
select tests.share_tap();
select tests.unfreeze();
select tests.create_user('demo');
select tests.create_user('normal');
update public.profiles set is_demo = true where user_id = tests.uid('demo');

select tests.as_user('normal');
select throws_ok('select public.reset_demo()', '42501', null, 'a normal account cannot reset');
select throws_ok(format('select private.seed_demo_arrivals(%L)', tests.uid('demo')), '42501', null, 'clients cannot call the arrivals seed');
select tests.as_user('demo');
select lives_ok('select public.reset_demo()', 'the demo account resets');
reset role;

select is((select count(*)::int from public.proposals where user_id = tests.uid('demo') and origin = 'connector' and status = 'pending'), 2, 'two arrivals wait');
select is((select count(*)::int from public.proposals where user_id = tests.uid('demo') and origin = 'connector' and status = 'approved'), 1, 'one was approved');
select is((select count(*)::int from public.proposals where user_id = tests.uid('demo') and status = 'pending' and type = 'decision'), 0, 'nothing waits under a type that the Inbox does not list');
select is((select count(*)::int from public.proposals where user_id = tests.uid('demo') and status = 'pending' and origin = 'inbox'), 5, 'the call notes still hold five items');
select is((select count(*)::int from public.proposals p where p.user_id = tests.uid('demo') and p.origin = 'connector'
  and not exists (select 1 from public.evidence e join public.source_chunks c on c.id = e.cited_chunk_id where e.subject_proposal_id = p.id and position(e.quote in c.content) > 0)), 0, 'every arrival quotes its stored original word for word');
select is((select count(*)::int from private.clock), 0, 'the clock is restored');
select is((select count(*)::int from public.memories where user_id = tests.uid('normal')), 0, 'the other account is untouched');
update public.profiles set is_demo = false where user_id = tests.uid('demo');
select throws_ok(format('select private.seed_demo_arrivals(%L)', tests.uid('demo')), '42501', null, 'a profile that is not a demo is refused');
select * from finish();
rollback;
