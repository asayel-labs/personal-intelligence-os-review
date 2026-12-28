-- Council decision path with the exact rows lib/council writes:
-- ten turns (failed calls included) fill the bound; the chair's synthesis becomes a pending
-- 'decision' proposal in its own batch with evidence; only approve_proposal (user action, with an
-- inline edit) creates the decision memory, which carries the proposal, the evidence and the link
-- back from the session. Deleting cited knowledge redacts the session and the pending proposal.
begin;
set search_path = public, extensions, tests;
select plan(15);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');

select tests.clock('2026-11-01 09:00+00');
select tests.as_user('noura');
create temp table m on commit drop as select * from public.create_memory('project', 'Riyadh offer', 'The Riyadh offer includes relocation support.');
create temp table m2 on commit drop as select * from public.create_memory('fact', 'Freelance', 'Three clients renewed this quarter.');
grant all on m, m2 to public;

insert into public.council_sessions (question, token_budget) values ('Take the Riyadh offer?', 160000);
create temp table s on commit drop as select id from public.council_sessions;
grant all on s to public;
update public.council_sessions set frame = 'Decision: Take the Riyadh offer?', status = 'running',
  evidence_snapshot = jsonb_build_array(jsonb_build_object('type', 'version', 'id', (select version_id from m)));

-- Ten calls: 4 assessments, 4 reviews, map, chair.
insert into public.council_turns (session_id, step, advisor, content, tokens_in, tokens_out)
  select (select id from s), 2, a::public.advisor,
         jsonb_build_object('v', 1, 'status', 'ok', 'inputs', jsonb_build_object('frame', true, 'peers', '[]'::jsonb), 'output', '{}'::jsonb), 900, 300
  from unnest(array['strategic','technical','critical','creative']) a;
insert into public.council_turns (session_id, step, advisor, content, tokens_in, tokens_out)
  select (select id from s), 3, a::public.advisor, '{"v":1,"status":"ok","inputs":{},"output":{}}', 1200, 250
  from unnest(array['strategic','technical','critical','creative']) a;
insert into public.council_turns (session_id, step, advisor, content) values ((select id from s), 4, 'system', '{"v":1,"status":"ok","inputs":{},"output":{}}');
insert into public.council_turns (session_id, step, advisor, content) values ((select id from s), 5, 'chair', '{"v":1,"status":"ok","inputs":{},"output":{}}');
select is((select count(*)::int from public.council_turns where session_id = (select id from s)), 10, 'a full session stores exactly ten turns');
select throws_ok($$insert into public.council_turns (session_id, step, advisor, content)
                   values ((select id from s), 5, 'chair', '{"v":1,"status":"failed","inputs":{},"failure":"timeout"}')$$,
  '54000', null, 'a retry after ten calls is refused, failed or not');
select is((select (content -> 'inputs' -> 'peers')::text from public.council_turns where step = 2 limit 1), '[]',
  'assessment turns record that no peer text was given (inspection point)');

-- Proposal exactly as proposeStep writes it.
insert into public.review_batches (origin, title) values ('council', 'Take the Riyadh offer?');
insert into public.proposals (batch_id, type, origin, payload, rationale)
  select b.id, 'decision', 'council',
         jsonb_build_object('kind', 'decision', 'title', 'Accept Riyadh', 'content', 'Accept the offer.', 'epistemic_status', 'decision',
                            'reason', 'Adopted from a Council Room synthesis', 'council_session_id', (select id from s)),
         'Accept, given relocation support.'
  from public.review_batches b;
insert into public.evidence (subject_proposal_id, cited_version_id, quote)
  select p.id, (select version_id from m), 'relocation support' from public.proposals p;
update public.council_sessions set status = 'awaiting_decision';

select is((select count(*)::int from public.proposals where origin = 'council' and type = 'decision'
            and payload @> jsonb_build_object('council_session_id', (select id from s))), 1,
  'the proposal is found by the session id in its payload');
select is((select count(*)::int from public.memories where kind = 'decision'), 0, 'nothing is knowledge before the user acts');

-- Another user cannot approve it.
reset role; select tests.as_user('omar');
select throws_ok($$select public.approve_proposal((select id from public.proposals limit 1))$$, 'P0002', null,
  'another user cannot approve the decision');

-- Step 6: approve with an inline edit (the edited payload keeps every other key).
reset role; select tests.clock('2026-11-01 10:00+00'); select tests.as_user('noura');
create temp table applied on commit drop as
  select public.approve_proposal(p.id, p.payload || jsonb_build_object('title', 'Accept Riyadh (edited)', 'content', 'Accept the offer; revisit in March.')) as a
  from public.proposals p;
grant all on applied to public;
create temp table d on commit drop as
  select (a ->> 'memory_id')::uuid as memory_id, (a ->> 'version_id')::uuid as version_id from applied;
grant all on d to public;
update public.council_sessions set status = 'decided', decision_memory_id = (select memory_id from d), decided_at = private.now();

select is((select kind::text from public.memories where id = (select memory_id from d)), 'decision', 'a decision memory exists');
select results_eq($$select title, content, epistemic_status::text, origin::text, change_reason from public.memory_versions where id = (select version_id from d)$$,
  $$values ('Accept Riyadh (edited)'::text, 'Accept the offer; revisit in March.'::text, 'decision'::text, 'council'::text, 'Adopted from a Council Room synthesis'::text)$$,
  'its first version holds the edited text, epistemic status decision, origin council and the reason');
select is((select proposal_id from public.memory_versions where id = (select version_id from d)), (select id from public.proposals limit 1),
  'the version points to the proposal it came from');
select is((select count(*)::int from public.evidence where subject_version_id = (select version_id from d) and cited_version_id = (select version_id from m)
            and quote = 'relocation support'), 1, 'the validated citation became evidence of the decision');
select is((select decision_memory_id from public.council_sessions), (select memory_id from d), 'the session links to the decision memory');
select is((select status from public.council_sessions), 'decided', 'the session is decided');
select is((select edited_payload ->> 'title' from public.proposals), 'Accept Riyadh (edited)', 'the edit is kept on the proposal for audit');

-- Deleting cited knowledge redacts the derived deliberation (second session, still pending).
insert into public.council_sessions (question, frame, evidence_snapshot)
  values ('Keep freelancing?', 'f', jsonb_build_array(jsonb_build_object('type', 'version', 'id', (select version_id from m2))));
insert into public.council_turns (session_id, step, advisor, content)
  select id, 2, 'critical', '{"v":1,"status":"ok","inputs":{},"output":{"position":"Clients renewed"}}' from public.council_sessions where question = 'Keep freelancing?';
insert into public.review_batches (origin, title) values ('council', 'Keep freelancing?');
insert into public.proposals (batch_id, type, origin, payload)
  select b.id, 'decision', 'council', jsonb_build_object('kind', 'decision', 'title', 'Keep freelancing', 'content', 'Stay.', 'council_session_id', s2.id)
  from public.review_batches b, public.council_sessions s2 where b.title = 'Keep freelancing?' and s2.question = 'Keep freelancing?';
insert into public.evidence (subject_proposal_id, cited_version_id, quote)
  select p.id, (select version_id from m2), 'Three clients renewed' from public.proposals p where p.payload ->> 'title' = 'Keep freelancing';
select public.delete_memory((select memory_id from m2));
select is((select content from public.council_turns t join public.council_sessions x on x.id = t.session_id where x.question = 'Keep freelancing?'),
  '{"redacted": true}'::jsonb, 'the session''s turns are redacted');
select is((select status::text from public.proposals where payload = '{"redacted": true}'::jsonb), 'rejected',
  'its pending decision proposal is redacted and can no longer be approved');

select * from finish();
rollback;
