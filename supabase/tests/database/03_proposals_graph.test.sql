-- Proposals (approval is transactional, idempotent, provenance-preserving) + temporal graph,
-- evidence visibility, bounded traversal, semantic retrieval.
begin;
set search_path = public, extensions, tests;
select plan(35);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('bob');

-- Source stored directly (user-submitted original — no approval), chunked.
select tests.clock('2026-09-14 10:00+00');
select tests.as_user('noura');
insert into public.sources (kind, title, mime, sha256, storage_path)
  values ('upload', 'Meeting notes 14 Sep', 'text/markdown', repeat('b', 64), 'x/notes.md');
insert into public.source_chunks (source_id, idx, content, char_start, char_end)
  select id, 0, 'Going with Supabase because we need pgvector. Dr. Hessa reviewed the plan.', 0, 74 from public.sources;
select is((select count(*)::int from public.sources), 1, 'original source stored without any approval step');
select is((select trust from public.sources), 'untrusted', 'uploaded sources are always marked untrusted');

-- Extraction produces a batch of proposals with evidence (server writes these with the user's JWT).
reset role; select tests.clock('2026-09-14 10:05+00'); select tests.as_user('noura');
insert into public.review_batches (origin, source_id, title) select 'inbox', id, 'Notes 14 Sep' from public.sources;
insert into public.proposals (batch_id, type, payload, origin, source_id, rationale)
  select b.id, 'decision', '{"title":"Move to Supabase","content":"Use Supabase with pgvector instead of Firebase.","valid_from":"2026-09-14T00:00:00Z"}', 'inbox', b.source_id, 'Stated decision'
  from public.review_batches b;
insert into public.proposals (batch_id, type, payload, origin, source_id)
  select b.id, 'memory', '{"kind":"person","title":"Dr. Hessa","content":"Thesis supervisor.","valid_from":"2026-06-01T00:00:00Z"}', 'inbox', b.source_id
  from public.review_batches b;
insert into public.evidence (subject_proposal_id, cited_chunk_id, quote)
  select p.id, c.id, 'Going with Supabase because we need pgvector.' from public.proposals p, public.source_chunks c
  where p.type = 'decision';
reset role;
create temp table ids on commit drop as
  select (select id from public.proposals where type = 'decision') as decision_p,
         (select id from public.proposals where type = 'memory') as person_p,
         (select id from public.review_batches) as batch_id;
grant select on ids to authenticated;

select tests.as_user('noura');
select is((select count(*)::int from public.knowledge_at()), 0, 'pending proposals are not knowledge');
select is((select status::text from public.proposals where id = (select decision_p from ids)), 'pending', 'proposals start pending');
select throws_ok($$insert into public.proposals (batch_id, type, payload, origin, status) values (null, 'memory', '{}', 'inbox', 'approved')$$,
  '42501', null, 'clients cannot create pre-approved proposals');

-- Approve one: transactional, provenance kept, evidence carried over.
reset role; select tests.clock('2026-09-14 11:00+00'); select tests.as_user('noura');
create temp table applied on commit drop as select public.approve_proposal((select decision_p from ids)) as r;
select is((select status::text from public.proposals where id = (select decision_p from ids)), 'approved', 'proposal approved');
select is((select v.origin::text from public.memory_versions v where v.id = ((select r from applied) ->> 'version_id')::uuid), 'inbox',
  'created knowledge keeps its AI origin');
select is((select v.proposal_id from public.memory_versions v where v.id = ((select r from applied) ->> 'version_id')::uuid),
  (select decision_p from ids), 'created knowledge points to its proposal');
select is((select v.source_id from public.memory_versions v where v.id = ((select r from applied) ->> 'version_id')::uuid),
  (select id from public.sources), 'created knowledge points to its source');
select is((select count(*)::int from public.evidence e where e.subject_version_id = ((select r from applied) ->> 'version_id')::uuid
             and e.quote = 'Going with Supabase because we need pgvector.'), 1,
  'the proposal''s evidence became evidence of the new version');

-- Idempotency & state machine.
select is(public.approve_proposal((select decision_p from ids)), (select r from applied), 'approving again returns the same result');
select is((select count(*)::int from public.memories), 1, '… and creates nothing new');
select throws_ok($$select public.reject_proposal((select decision_p from ids))$$, '55000', null, 'an approved proposal cannot be rejected');
select lives_ok($$select public.reject_proposal((select person_p from ids))$$, 'reject a pending proposal');
select lives_ok($$select public.reject_proposal((select person_p from ids))$$, 'rejecting twice is a no-op');
select throws_ok($$select public.approve_proposal((select person_p from ids))$$, '55000', null, 'a rejected proposal cannot be approved');
reset role;
select tests.as_user('bob');
select throws_ok($$select public.approve_proposal((select decision_p from ids))$$, 'P0002', null, 'another user cannot approve it');
reset role;
grant select on ids to service_role;
select tests.as_service();
select throws_ok($$select public.approve_proposal((select decision_p from ids))$$, '42501', 'not authenticated',
  'the server role without a human user cannot approve');
reset role;

-- Batch approval is all-or-nothing; edited payloads keep the original for provenance.
select tests.clock('2026-09-14 12:00+00'); select tests.as_user('noura');
insert into public.proposals (batch_id, type, payload, origin)
  select (select batch_id from ids), 'memory', '{"kind":"skill","title":"pgvector","content":"Learning it.","valid_from":"2026-09-14T00:00:00Z"}', 'inbox';
insert into public.proposals (batch_id, type, payload, origin)
  select (select batch_id from ids), 'memory', '{"kind":"not-a-kind","title":"Broken","content":"x"}', 'inbox';
select throws_ok($$select * from public.approve_batch((select batch_id from ids))$$, '22P02', null,
  'a batch with an invalid proposal fails as a whole …');
select is((select count(*)::int from public.proposals where status = 'pending'), 2, '… and nothing in it was applied');
select is((select count(*)::int from public.memories), 1, '… no partial knowledge was created');
select lives_ok($$select public.reject_proposal((select id from public.proposals where payload ->> 'title' = 'Broken'))$$, 'reject the broken one');
select is((select count(*)::int from public.approve_batch((select batch_id from ids))), 1, 'approve the rest of the batch in one action');

reset role; select tests.clock('2026-09-14 13:00+00'); select tests.as_user('noura');
select throws_ok($$insert into public.memory_links (from_memory_id, to_memory_id, relation_type, reason, valid_from, origin)
                   select m1.id, m2.id, 'relates_to', 'ai', '2026-09-01', 'dream'
                   from public.memories m1, public.memories m2 where m1.id <> m2.id limit 1$$,
  '42501', 'AI-originated links require an approved proposal', 'AI-origin links cannot be written directly (needs an approved proposal)');
insert into public.proposals (batch_id, type, payload, origin)
  select (select batch_id from ids), 'link',
    jsonb_build_object('from_memory_id', (select v.memory_id from public.memory_versions v where v.title = 'Move to Supabase'),
                       'to_memory_id', (select v.memory_id from public.memory_versions v where v.title = 'pgvector'),
                       'relation_type', 'requires_skill', 'reason', 'Decision depends on vector search', 'classification', 'inferred',
                       'valid_from', '2026-09-14T00:00:00Z'), 'dream';
select lives_ok($$select public.approve_proposal((select id from public.proposals where type = 'link'),
                   (select payload || '{"reason":"Edited: vector search drove the decision"}' from public.proposals where type = 'link'))$$,
  'approve with an edit');
select is((select reason from public.memory_links), 'Edited: vector search drove the decision', 'the edited payload was applied');
select is((select payload ->> 'reason' from public.proposals where type = 'link'), 'Decision depends on vector search',
  'the original AI payload is preserved for provenance');
select is((select classification::text || '/' || origin::text from public.memory_links), 'inferred/dream', 'link keeps inferred classification and origin');

-- ── Temporal graph & evidence visibility ────────────────────────────────────
select is((select count(*)::int from public.links_at('2026-09-14 12:30', '2026-09-14 12:30')), 0,
  'link is invisible before it was recorded');
select is((select count(*)::int from public.links_at()), 1, 'link visible now');
select is((select count(*)::int from public.evidence_for(((select r from applied) ->> 'version_id')::uuid, null, '2026-09-14 10:30')), 0,
  'evidence is invisible before it existed');
select is((select count(*)::int from public.evidence_for(((select r from applied) ->> 'version_id')::uuid)), 1, 'evidence visible now');
select is((select count(*)::int from public.graph_neighbors(array[((select r from applied) ->> 'memory_id')::uuid], 9, null, null, 1000)), 1,
  'graph traversal returns the neighbour (depth/limit are clamped)');
select throws_ok($$select * from public.graph_neighbors(array_fill(gen_random_uuid(), array[51]))$$, '22023', null,
  'traversal rejects more than 50 seeds');

-- ── Semantic retrieval (deterministic one-hot embeddings) ───────────────────
update public.memory_versions set embedding = tests.onehot(7) where title = 'pgvector';
select is((select title from public.search_knowledge('zzz-no-lexical-match', tests.onehot(7)) limit 1), 'pgvector',
  'vector similarity retrieves the matching version');

select * from finish();
rollback;
