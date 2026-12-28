-- Security hardening (migration 1300): deleting knowledge redacts the proposal that created it,
-- redaction covers the carry lineage, exact usage sums, and isolation of all of the above.
begin;
set search_path = public, extensions, tests;
select plan(16);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('bob');

-- ── Knowledge created through approved proposals ────────────────────────────
select tests.clock('2026-09-01 09:00+00');
select tests.as_user('noura');
insert into public.review_batches (origin, title) values ('inbox', 'Notes');
insert into public.proposals (batch_id, type, payload, origin, rationale)
  select id, 'memory', '{"kind":"person","title":"Dr. Hessa","content":"Private clinic note about Dr. Hessa.","valid_from":"2026-06-01T00:00:00Z"}', 'inbox', 'Mentioned in notes'
  from public.review_batches;
insert into public.proposals (batch_id, type, payload, origin, rationale)
  select id, 'memory', '{"kind":"project","title":"Thesis","content":"Graduation thesis.","valid_from":"2026-06-01T00:00:00Z"}', 'inbox', 'Mentioned in notes'
  from public.review_batches;
select lives_ok($$select public.approve_batch((select id from public.review_batches))$$, 'batch approved');
reset role;
create temp table p on commit drop as
  select (select id from public.proposals where payload ->> 'title' = 'Dr. Hessa') as hessa_p,
         (select id from public.proposals where payload ->> 'title' = 'Thesis') as thesis_p,
         (select (applied ->> 'memory_id')::uuid from public.proposals where payload ->> 'title' = 'Dr. Hessa') as hessa_m,
         (select (applied ->> 'memory_id')::uuid from public.proposals where payload ->> 'title' = 'Thesis') as thesis_m;
grant select on p to authenticated;

select tests.as_user('noura');
insert into public.review_batches (origin, title) values ('inbox', 'Links');
insert into public.proposals (batch_id, type, payload, origin, rationale)
  select b.id, 'link', jsonb_build_object('from_memory_id', (select hessa_m from p), 'to_memory_id', (select thesis_m from p),
         'relation_type', 'relates_to', 'reason', 'Dr. Hessa supervises the thesis (private reason).', 'valid_from', '2026-06-01T00:00:00Z'),
         'inbox', 'Link rationale'
  from public.review_batches b where b.title = 'Links';
select lives_ok($$select public.approve_batch((select id from public.review_batches where title = 'Links'))$$, 'link batch approved');
reset role;
create temp table lp on commit drop as select id from public.proposals where type = 'link';

-- Bob cannot redact Noura's knowledge or see her usage.
select tests.as_user('bob');
select throws_ok($$select public.redact_version((select (applied ->> 'version_id')::uuid from public.proposals limit 1))$$,
  'P0002', null, 'another user cannot redact (sees nothing)');
reset role;

-- ── Deleting a memory redacts the proposal that created it, and its link's proposal ──
select tests.clock('2026-09-10 09:00+00'); select tests.as_user('noura');
select is(public.delete_memory((select hessa_m from p)), true, 'delete_memory succeeds');
reset role;
select ok((select redacted_at is not null from public.proposals where id = (select hessa_p from p)), 'the creating proposal is redacted');
select is((select count(*)::int from public.proposals where id = (select hessa_p from p) and (payload::text like '%clinic%' or coalesce(rationale, '') <> '')), 0,
  'its payload and rationale no longer hold the content');
select ok((select redacted_at is not null from public.proposals where id = (select id from lp)), 'the proposal that created the deleted link is redacted');
select is((select count(*)::int from public.proposals where id = (select id from lp) and payload::text like '%private reason%'), 0, 'the link reason is gone from the proposal');
select ok((select redacted_at is null from public.proposals where id = (select thesis_p from p)), 'unrelated proposals are untouched');

-- ── Redaction covers carry versions holding the same text ───────────────────
select tests.clock('2026-09-20 09:00+00'); select tests.as_user('noura');
select isnt(public.record_change((select thesis_m from p), 'update', 'Thesis', 'Thesis on retrieval.', '2026-09-15', null, 'Topic chosen'),
  null, 'an update creates a carry version of the original text');
reset role;
select is((select count(*)::int from public.memory_versions where memory_id = (select thesis_m from p) and content = 'Graduation thesis.'), 2,
  'original + carry both hold the text');
select tests.as_user('noura');
select lives_ok($$select public.redact_version((select v.id from public.memory_versions v where v.memory_id = (select thesis_m from p) and v.change_type = 'carry'))$$,
  'redacting the carry version');
reset role;
select is((select count(*)::int from public.memory_versions where memory_id = (select thesis_m from p) and content = 'Graduation thesis.'), 0,
  'the text is gone from the whole lineage (original and carry)');
select is((select content from public.memory_versions where memory_id = (select thesis_m from p) and change_type = 'update'), 'Thesis on retrieval.',
  'the newer, different version is kept');

-- ── Exact usage sums, scoped by RLS ─────────────────────────────────────────
select tests.as_user('noura');
insert into public.usage_events (user_id, kind, model, tokens_in, tokens_out)
  select auth.uid(), 'assistant', 'm', 10, 5 from generate_series(1, 1200);
select is(public.usage_tokens_since('2000-01-01'), 18000::bigint, 'sum covers every row (beyond the 1000-row API page)');
reset role;
select tests.as_user('bob');
select is(public.usage_tokens_since('2000-01-01'), 0::bigint, 'another user sees none of it');
reset role;

select * from finish();
rollback;
