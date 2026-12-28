-- Demo seed (/): coverage counts, valid/record divergences,
-- temporal integrity, verbatim evidence, isolation (RLS), reset, and clock safety.
begin;
set search_path = public, extensions, tests;
select plan(85);
select tests.share_tap();
select tests.unfreeze();
select tests.create_user('demo');
select tests.create_user('normal');
update public.profiles set is_demo = true where user_id = tests.uid('demo');

-- Everything one account holds, as counts (superuser view, bypasses RLS).
create function pg_temp.counts(p uuid) returns jsonb language sql as $$
  select jsonb_build_object(
    'memories', (select count(*) from public.memories where user_id = p),
    'versions', (select count(*) from public.memory_versions where user_id = p),
    'links', (select count(*) from public.memory_links where user_id = p),
    'evidence', (select count(*) from public.evidence where user_id = p),
    'conflicts', (select count(*) from public.conflicts where user_id = p),
    'sources', (select count(*) from public.sources where user_id = p),
    'chunks', (select count(*) from public.source_chunks where user_id = p),
    'review_batches', (select count(*) from public.review_batches where user_id = p),
    'proposals', (select count(*) from public.proposals where user_id = p),
    'pending', (select count(*) from public.proposals where user_id = p and status = 'pending'),
    'council_sessions', (select count(*) from public.council_sessions where user_id = p),
    'council_turns', (select count(*) from public.council_turns where user_id = p),
    'conversations', (select count(*) from public.conversations where user_id = p),
    'usage_events', (select count(*) from public.usage_events where user_id = p),
    'dream_runs', (select count(*) from public.dream_runs where user_id = p))
$$;
-- Current title of a demo memory identified by any title it ever had.
create function pg_temp.mem(p_title text) returns uuid language sql as $$
  select memory_id from public.memory_versions where user_id = tests.uid('demo') and title = p_title limit 1
$$;

-- The normal user has data of their own before the demo is seeded.
select tests.as_user('normal');
select lives_ok($$select public.create_memory('idea', 'Normal user idea', 'Private to the normal user.', '2026-11-01')$$,
  'a normal user writes their own memory');
reset role;

-- ── Seeding is guarded ──────────────────────────────────────────────────────
select throws_ok($$select private.seed_demo(tests.uid('normal'))$$, '42501', null, 'seed refuses an account that is not flagged is_demo');
select throws_ok($$select private.seed_demo(null)$$, '22023', null, 'seed refuses a null user');
select tests.as_user('normal');   -- caller identity that must be restored afterwards
reset role;
create temp table seeded on commit drop as select private.seed_demo(tests.uid('demo')) as c;
select is((select count(*)::int from private.clock), 0, 'the clock is unfrozen after seeding (no frozen clock before)');
select is(auth.uid(), tests.uid('normal'), 'the caller''s JWT claims are restored after seeding');
select throws_ok($$select private.seed_demo(tests.uid('demo'))$$, '55000', null, 'seed refuses an account that already holds data');
select is(((select c from seeded) ->> 'pending_proposals')::int, 5, 'seed returns its counts (5 pending proposals)');
select is(((select c from seeded) ->> 'memories')::int, (select count(*)::int from public.memories where user_id = tests.uid('demo')),
  'returned memory count matches the table');

-- ── coverage counts (computed here, not trusted from the seed) ────
create temp table d on commit drop as select tests.uid('demo') as u;
grant select on d, seeded to authenticated;
select ok((select count(*) from (select memory_id from public.memory_versions where user_id = (select u from d)
             group by memory_id having count(*) > 1) s) >= 10, '≥ 10 memories with multiple versions');
select ok((select count(*) from public.memory_versions where user_id = (select u from d) and change_type = 'correct') >= 2, '≥ 2 corrections');
select ok((select count(*) from public.memory_versions where user_id = (select u from d) and change_type = 'retract') >= 1, '≥ 1 retraction');
select ok((select count(*) from public.memory_versions where user_id = (select u from d) and change_type = 'update') >= 5, 'several world-changed updates');
select ok((select count(*) from public.conflicts where user_id = (select u from d) and relation = 'contradicts') >= 8, '≥ 8 contradictions flagged as conflicts');
select ok((select count(*) from public.conflicts where user_id = (select u from d) and status = 'open') >= 2, 'some conflicts are open (Today shows them)');
select ok((select count(*) from public.conflicts where user_id = (select u from d) and status = 'resolved') >= 4, 'some conflicts are resolved');
select ok((select count(*) from public.conflicts where user_id = (select u from d) and status = 'dismissed') >= 1, 'at least one conflict was dismissed');
select is((select count(*)::int from public.conflicts where user_id = (select u from d) and status <> 'open' and (resolution is null or btrim(resolution) = '')), 0,
  'every closed conflict carries its resolution');
select is((select count(*)::int from public.audit_log a join public.conflicts c on c.id = a.target_id
           where c.user_id = (select u from d) and c.status <> 'open' and a.action = c.status::text),
          (select count(*)::int from public.conflicts where user_id = (select u from d) and status <> 'open'),
  'every resolution has a user action in the audit log');
select ok((select count(*) from public.memory_links where user_id = (select u from d)) >= 25, '≥ 25 typed links');
select is((select count(*)::int from public.memory_links where user_id = (select u from d) and btrim(reason) = ''), 0, 'every link has a reason');
select ok((select count(distinct relation_type) from public.memory_links where user_id = (select u from d)) >= 8, 'links use ≥ 8 relation types');
select ok((select count(distinct (mf.kind, mt.kind)) from public.memory_links l join public.memories mf on mf.id = l.from_memory_id
           join public.memories mt on mt.id = l.to_memory_id where l.user_id = (select u from d)) >= 10, 'links connect ≥ 10 distinct kind pairs');
select ok((select count(distinct kind) from public.memories where user_id = (select u from d)) = 11, 'all 11 memory kinds are present');
select ok((select count(*) from public.memory_links where user_id = (select u from d) and sys_to is null and valid_to is not null) >= 2,
  '≥ 2 links ended in valid time');
select is((select count(*)::int from public.memories m where m.user_id = (select u from d) and m.kind = 'decision'
           and exists (select 1 from public.memory_versions v where v.memory_id = m.id and v.change_type in ('update', 'correct'))), 3,
  '3 decisions with history (stack, scope, job offer)');
select is((select count(*)::int from public.council_sessions where user_id = (select u from d) and status = 'decided' and decision_memory_id is not null and decided_at is not null), 1,
  'one decided Council session linked to its decision memory');
select ok((select count(*) from public.council_turns t join public.council_sessions s on s.id = t.session_id where s.user_id = (select u from d)) between 1 and 10,
  'the Council session has 1–10 turns');
select is((select count(*)::int from public.council_turns where user_id = (select u from d) and step = 2 and content ? 'position' and content ? 'arguments'
           and content ? 'key_assumption' and content ? 'would_change_mind'), 4, 'four independent assessments in the advisor shape');
select is((select coalesce(sum(tokens_in + tokens_out), 0)::int from public.council_turns where user_id = (select u from d)), 0,
  'seeded turns claim no token usage (no model was called)');
select is((select v.memory_id from public.memory_versions v join public.council_sessions s on s.decision_memory_id = v.memory_id
           where s.user_id = (select u from d) and v.origin = 'council' and v.proposal_id is not null and v.sys_to is null limit 1),
          (select decision_memory_id from public.council_sessions where user_id = (select u from d)),
  'the Council decision became a decision version through an approved proposal');
select is((select edited_payload is not null from public.proposals where user_id = (select u from d) and origin = 'council'), true,
  'the Council decision was approved with a user edit');
select ok((select count(*) from public.sources where user_id = (select u from d)) >= 8, '≥ 8 synthetic source notes');
select ok((select count(*) from public.evidence where user_id = (select u from d) and subject_version_id is not null) >= 25, 'versions carry evidence');
select ok((select count(*) from public.evidence where user_id = (select u from d) and subject_link_id is not null) >= 3, 'links carry evidence');
select ok((select count(*) from public.evidence where user_id = (select u from d) and cited_version_id is not null) >= 2, 'some evidence cites earlier versions');

-- Pending review batch for a guest (one batch, one review action).
select is((select count(*)::int from public.review_batches b where b.user_id = (select u from d)
           and exists (select 1 from public.proposals p where p.batch_id = b.id and p.status = 'pending')), 1, 'exactly one batch awaits review');
select is((select origin::text from public.review_batches b where b.user_id = (select u from d)
           and exists (select 1 from public.proposals p where p.batch_id = b.id and p.status = 'pending')), 'inbox', 'the pending batch comes from the Inbox');
select ok((select count(*) from public.proposals where user_id = (select u from d) and status = 'pending') between 4 and 6, '4–6 pending proposals');
select is((select count(*)::int from public.proposals p where p.user_id = (select u from d) and p.status = 'pending'
           and not exists (select 1 from public.evidence e where e.subject_proposal_id = p.id and e.quote is not null)), 0,
  'every pending proposal has a quoted piece of evidence');
select is((select count(distinct type)::int from public.proposals where user_id = (select u from d) and status = 'pending'), 4,
  'pending proposals mix memory, decision, link and version types');

-- ── Evidence quotes are verbatim (deterministic layer) ───────────────
select is((select count(*)::int from public.evidence e join public.source_chunks c on c.id = e.cited_chunk_id
           where e.user_id = (select u from d) and (e.quote is null or position(e.quote in c.content) = 0)), 0,
  'every chunk citation quotes its chunk verbatim');
select is((select count(*)::int from public.evidence e join public.memory_versions v on v.id = e.cited_version_id
           where e.user_id = (select u from d) and (e.quote is null or position(e.quote in v.content) = 0)), 0,
  'every version citation quotes its version verbatim');
select is((select count(*)::int from public.evidence e join public.source_chunks c on c.id = e.cited_chunk_id
           join public.sources s on s.id = c.source_id
           left join public.memory_versions v on v.id = e.subject_version_id
           left join public.memory_links l on l.id = e.subject_link_id
           where e.user_id = (select u from d) and (s.ingested_at > e.sys_from or v.sys_from > e.sys_from or l.sys_from > e.sys_from)), 0,
  'no evidence predates what it cites or what it supports');

-- ── valid time vs record time give different, correct answers ──────
select tests.as_user('demo');
select is((select title from public.knowledge_at('2026-08-01 12:00+00', '2026-08-01 12:00+00') where memory_id = pg_temp.mem('موعد تسليم مشروع التخرج: 15 ديسمبر')),
  'موعد تسليم مشروع التخرج: 15 ديسمبر', 'deadline as recorded on 1 Aug: 15 December (the wrong belief held then)');
select is((select title from public.knowledge_at(null, '2026-08-01 12:00+00') where memory_id = pg_temp.mem('موعد تسليم مشروع التخرج: 15 ديسمبر')),
  'موعد تسليم مشروع التخرج: 8 ديسمبر', 'deadline as valid on 1 Aug (known now): 8 December (retroactive correction)');
select is((select title from public.knowledge_at('2026-08-20 12:00+00', '2026-08-20 12:00+00') where memory_id = pg_temp.mem('سعر الساعة مع استوديو نقطة وفاصلة: 150 ريالاً')),
  'سعر الساعة مع استوديو نقطة وفاصلة: 150 ريالاً', 'rate as recorded on 20 Aug: 150');
select is((select title from public.knowledge_at(null, '2026-08-20 12:00+00') where memory_id = pg_temp.mem('سعر الساعة مع استوديو نقطة وفاصلة: 150 ريالاً')),
  'سعر الساعة مع استوديو نقطة وفاصلة: 180 ريالاً', 'rate as valid on 20 Aug: 180 (changed 1 Aug, learned 10 Sep)');
select is((select title from public.knowledge_at(null, '2026-07-10 12:00+00') where memory_id = pg_temp.mem('سعر الساعة مع استوديو نقطة وفاصلة: 150 ريالاً')),
  'سعر الساعة مع استوديو نقطة وفاصلة: 150 ريالاً', 'rate as valid on 10 Jul is still 150 (carried, not overwritten)');
select is((select title from public.knowledge_at('2026-06-10 12:00+00', '2026-06-10 12:00+00') where memory_id = pg_temp.mem('انتقلت إلى الرياض في مارس 2026')),
  'انتقلت إلى الرياض في مارس 2026', 'move to Riyadh as recorded on 10 Jun: March');
select is((select title from public.knowledge_at(null, '2026-06-10 12:00+00') where memory_id = pg_temp.mem('انتقلت إلى الرياض في مارس 2026')),
  'انتقلت إلى الرياض في يناير 2026', 'move to Riyadh as valid on 10 Jun: January (corrected past date)');
select is((select title from public.knowledge_at('2026-08-15 12:00+00', '2026-08-15 12:00+00') where memory_id = pg_temp.mem('ريم مؤلفة مشاركة في الورقة')),
  'ريم مؤلفة مشاركة في الورقة', 'co-authorship as recorded on 15 Aug: believed then');
select is((select count(*)::int from public.knowledge_at(null, '2026-08-15 12:00+00') where memory_id = pg_temp.mem('ريم مؤلفة مشاركة في الورقة')), 0,
  'co-authorship as valid on 15 Aug: nothing (retracted for its whole period)');
select is((select title from public.knowledge_at('2026-09-10 12:00+00', '2026-09-10 12:00+00') where memory_id = pg_temp.mem('تقنيات مشروع التخرج: Firebase')),
  'تقنيات مشروع التخرج: Firebase', 'stack as recorded on 10 Sep: Firebase');
select is((select title from public.knowledge_at(null, '2026-09-10 12:00+00') where memory_id = pg_temp.mem('تقنيات مشروع التخرج: Firebase')),
  'تقنيات مشروع التخرج: Supabase + pgvector', 'stack as valid on 10 Sep: Supabase (valid from 1 Sep, recorded 14 Sep)');
select is((select title from public.knowledge_at('2026-09-01 00:00+00', '2026-09-01 00:00+00') where memory_id = pg_temp.mem('خطة الموقع الشخصي: Webflow وإطلاق في سبتمبر')),
  'خطة الموقع الشخصي: Webflow وإطلاق في سبتمبر', 'J3: portfolio plan as recorded on 1 Sep is the old plan');
select is((select title from public.knowledge_at() where memory_id = pg_temp.mem('خطة الموقع الشخصي: Webflow وإطلاق في سبتمبر')),
  'خطة الموقع الشخصي: Next.js وإطلاق في ديسمبر', 'J3: … and the current plan is the new one');

-- ── Temporal integrity: nothing recorded after t is visible at t ────────────
create temp table probes on commit drop as
  select unnest(array['2026-06-09 00:00', '2026-07-01 00:00', '2026-08-18 14:00', '2026-09-14 10:30', '2026-10-01 00:00',
                      '2026-11-19 00:00', '2026-11-28 13:59']::timestamptz[]) as t;
select is((select count(*)::int from probes p, public.knowledge_at(p.t, p.t) k where k.sys_from > p.t), 0,
  'versions: none recorded after t is visible as recorded on t');
select is((select count(*)::int from probes p, public.links_at(p.t, p.t) k join public.memory_links l on l.id = k.link_id where l.sys_from > p.t), 0,
  'links: none recorded after t is visible as recorded on t');
select is((select count(*)::int from probes p, public.knowledge_at(p.t, p.t) k, public.evidence_for(k.version_id, null, p.t) e
           join public.evidence x on x.id = e.evidence_id where x.sys_from > p.t), 0,
  'evidence: none recorded after t is visible at t');
select is((select count(*)::int from probes p, unnest(array['pgvector', 'Supabase', 'Firebase', 'ديسمبر', 'ريم', 'الرياض']) q,
           public.search_knowledge(q, null, p.t, p.t) s
           left join public.memory_versions v on v.id = s.item_id left join public.source_chunks c on c.id = s.item_id
           where coalesce(v.sys_from, c.created_at) > p.t), 0,
  'search: no version or chunk recorded after t is found at t');
select is((select count(*)::int from public.search_knowledge('pgvector', null, '2026-09-10 12:00+00', '2026-09-10 12:00+00')), 0,
  'leak probe: pgvector is unknown as of 10 Sep (first recorded 14 Sep)');
select ok((select count(*) from public.search_knowledge('pgvector', null, '2026-09-20 12:00+00', '2026-09-20 12:00+00')) > 0,
  '… and known as of 20 Sep');
select is((select count(*)::int from public.links_at('2026-09-15 12:00+00', '2026-09-15 12:00+00') k join public.memory_links l on l.id = k.link_id
           where l.reason = 'خالد عضو في فريق المشروع.'), 1, 'a link believed on 15 Sep …');
select is((select count(*)::int from public.links_at() k where k.reason = 'خالد عضو في فريق المشروع.'), 0, '… is retracted now (history kept)');
select is((select count(*)::int from public.memory_versions where user_id = (select u from d) and (sys_from < '2026-06-01' or sys_from > now())), 0,
  'all seeded system times lie between 1 Jun 2026 and now');

-- ── Isolation ───────────────────────────────────────────────────
reset role;
select tests.as_user('normal');
select is((select count(*)::int from public.memories), 1, 'the normal user sees only their own memory');
select is((select count(*)::int from public.sources) + (select count(*)::int from public.evidence) + (select count(*)::int from public.conflicts)
          + (select count(*)::int from public.proposals) + (select count(*)::int from public.council_sessions)
          + (select count(*)::int from public.memory_links), 0, 'the normal user sees no demo sources, evidence, conflicts, proposals, council or links');
select is((select count(*)::int from public.search_knowledge('Supabase')), 0, 'search never returns demo data to another user');
select throws_ok($$select public.reset_demo()$$, '42501', null, 'a normal user cannot reset (not a demo account)');
select throws_ok($$select private.seed_demo(auth.uid())$$, '42501', null, 'clients cannot call the seed function');
reset role;
select tests.as_anon();
select throws_ok($$select public.reset_demo()$$, '42501', null, 'anon cannot reset');
reset role;

-- ── Reset restores exactly the seed (twice), touches nobody else ────────────
-- usage recorded before a reset must survive it (it backs the AI budgets)
select tests.as_user('demo');
insert into public.usage_events (user_id, kind, model, tokens_in, tokens_out) values (auth.uid(), 'assistant', 'test-model', 1000, 200);
reset role;
-- A reset also adds what outside assistants sent, so the state to restore is the seed plus those arrivals.
select private.seed_demo_arrivals(tests.uid('demo'));
create temp table before_reset on commit drop as select pg_temp.counts(tests.uid('demo')) as c, pg_temp.counts(tests.uid('normal')) as n,
  (select count(*) from public.audit_log where user_id = tests.uid('demo')) as audit;
select tests.as_user('demo');
-- some guest activity that a reset must discard
select lives_ok($$select public.approve_batch((select batch_id from public.proposals where status = 'pending' limit 1))$$, 'a guest approves the pending batch');
select lives_ok($$insert into public.conversations (title) values ('Guest chat')$$, 'a guest starts a conversation');
create temp table r1 on commit drop as select public.reset_demo() as r;
reset role;
select is(pg_temp.counts(tests.uid('demo')), (select c from before_reset), 'reset #1 restores exactly the seeded counts');
select is((select count(*) from public.audit_log where user_id = tests.uid('demo')), (select audit from before_reset) + 1, 'audit log = seed history + one reset entry');
select is((select r -> 'seeded' from r1), (select c from seeded), 'reset reports the same seed counts');
select is((select r -> 'storage_paths_to_remove' from r1), '[]'::jsonb, 'no storage objects to remove for a pasted-notes seed');
select is((select count(*)::int from public.usage_events where user_id = tests.uid('demo') and model = 'test-model'), 1, 'usage records survive a reset (budgets cannot be refilled)');
select tests.as_user('demo');
select throws_ok($$select public.reset_demo()$$, '55P03', null, 'a second reset within 2 minutes is refused');
reset role;
select ok((select count(*) from public.audit_log where user_id = tests.uid('demo') and action = 'reset_demo') = 1, 'the refused reset left no trace');
select tests.clock('2099-03-01 12:00+00');
select tests.as_user('demo');
create temp table r2 on commit drop as select public.reset_demo() as r;
reset role;
select is(pg_temp.counts(tests.uid('demo')), (select c from before_reset), 'reset #2 restores exactly the seeded counts again');
select is((select frozen_at from private.clock), '2099-03-01 12:00+00'::timestamptz, 'a previously frozen clock is restored, not dropped');
select tests.unfreeze();
select is(pg_temp.counts(tests.uid('normal')), (select n from before_reset), 'the normal user''s data is untouched by resets');
select tests.as_user('demo');
select is((select title from public.knowledge_at(null, '2026-08-01 12:00+00') where memory_id = pg_temp.mem('موعد تسليم مشروع التخرج: 15 ديسمبر')),
  'موعد تسليم مشروع التخرج: 8 ديسمبر', 'divergences hold after reset (new ids, same history)');
reset role;
select is((select count(*)::int from private.clock), 0, 'the clock is not left frozen');

select * from finish();
rollback;
