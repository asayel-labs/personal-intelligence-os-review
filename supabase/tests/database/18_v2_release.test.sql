-- Word forms and titles in the outside search; a running reading obeys the owner.
begin;
set search_path = public, extensions, tests;
select no_plan();
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');
create temp table ids (k text primary key, v uuid) on commit drop;
grant all on ids to authenticated, anon;
create function pg_temp.id(p text) returns uuid language sql as $$ select v from ids where k = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.mem(k text, t text, c text) returns void language sql as $$
  insert into ids select k, r.memory_id from public.create_memory('goal', t, c, '2026-01-01') r $$;
create function pg_temp.search(q text, forms text[], sys timestamptz default null) returns jsonb language sql as $$
  select public.mcp_search(pg_temp.h('tok'), 'res', q, null, null, sys, null, 10, forms) $$;

select tests.clock('2026-06-01 09:00+00');
select tests.as_user('omar');
select pg_temp.mem('omar', 'OMARMARK', 'رسالة عمر');
update public.memories set external_access = 'shared';
select tests.as_user('noura');
select pg_temp.mem('thesis', 'الرسالة', 'تسليم الرسالة قبل الصيف');
select pg_temp.mem('camera', 'الكاميرا', 'ادخار ثمنها');
select pg_temp.mem('closed', 'CLOSEDMARK', 'رسالة مغلقة');
select pg_temp.mem('secret', 'SECRETMARK', 'رسالة خاصة');
update public.memories set external_access = 'shared' where id in (pg_temp.id('thesis'), pg_temp.id('camera'));
update public.memories set ai_access = 'private' where id = pg_temp.id('secret');
select public.mcp_consent('app', 'App', 'claude.ai', 'http://localhost/c', repeat('c', 43), 'res', array['knowledge:read', 'history:read'], pg_temp.h('code'));
select tests.as_anon();
select ok((public.mcp_exchange(pg_temp.h('code'), 'app', 'http://localhost/c', repeat('c', 43), 'res', pg_temp.h('tok'), pg_temp.h('ref')) ->> 'ok')::boolean, 'connected');

select is(pg_temp.search('رسالتي', null) -> 'results', '[]', 'the word as asked finds nothing');
select is(pg_temp.search('رسالتي', array['رسال']) #>> '{results,0,title}', 'الرسالة', 'another form of the word finds it');
select is(jsonb_array_length(pg_temp.search('رسالتي', array['رسال']) -> 'results'), 1, 'and only it');
select is(pg_temp.search('رسالتي', array['رسال']) #>> '{more,0,title}', 'الكاميرا', 'the other shared item comes as a title');
select is((pg_temp.search('رسالتي', array['رسال']) ->> 'more_total')::int, 1, 'the count is of shared items only');
select unalike(pg_temp.search('رسالتي', array['رسال'])::text, '%MARK%', 'nothing closed, private or of another person, in results or titles');
select is(pg_temp.search('x', null, '2026-05-01'), '{"results": []}'::jsonb, 'as of a day before they were recorded, there are no titles either');
select throws_ok($$ select pg_temp.search('x', array['abc:*|def']) $$, '22023', null, 'a form cannot carry an operator');
select throws_ok($$ select pg_temp.search('x', array['ab''c']) $$, '22023', null, 'nor a quote');
select throws_ok($$ select pg_temp.search('x', array['ab']) $$, '22023', null, 'nor be too short');
select throws_ok($$ select pg_temp.search('x', array_fill('abc'::text, array[301])) $$, '22023', null, 'nor be too many');
select tests.as_user('noura');
select ok((select bool_and(r.items <@ array[pg_temp.id('thesis'), pg_temp.id('camera')]) and bool_or(pg_temp.id('camera') = any (r.items)) from public.mcp_requests r), 'the log names the titles that were given');

-- ── Originals follow the stream they came through ───────────────────────────
reset role;
insert into public.connections (id, user_id, provider, account_id, account_label, ai_access, status) values
  (md5('open')::uuid, tests.uid('noura'), 'github', 'a', 'a', 'allowed', 'active'),
  (md5('shut')::uuid, tests.uid('noura'), 'github', 'b', 'b', 'private', 'active'),
  (md5('gone')::uuid, tests.uid('noura'), 'github', 'c', 'c', 'allowed', 'disconnected');
select tests.as_user('noura');
create function pg_temp.src(conn text, sha text, ai text) returns text language sql as $$
  insert into public.sources (kind, title, sha256, provider, connection_id, ai_access) values ('connected', sha, md5(sha) || md5(sha), 'github', md5(conn)::uuid, ai) returning ai_access $$;
select is(pg_temp.src('open', '1', 'allowed'), 'allowed', 'an open stream stores open originals');
select is(pg_temp.src('open', '2', 'private'), 'private', 'and may store a private one');
select is(pg_temp.src('shut', '3', 'allowed'), 'private', 'a closed stream stores private ones, whatever the reading believed when it began');
select throws_ok($$ select pg_temp.src('gone', '4', 'allowed') $$, '55000', null, 'a disconnected account stores nothing');
select lives_ok($$ insert into public.sources (kind, title, sha256) values ('note', 'n', repeat('a', 64)) $$, 'notes are unaffected');

-- ── Evidence follows a version that was written again with an end date ──────
insert into ids select 'src', id from public.sources where kind = 'note';
insert into public.source_chunks (source_id, idx, content, char_start, char_end) values (pg_temp.id('src'), 0, 'first words, then second words', 0, 30);
insert into ids select 'first', id from public.memory_versions where memory_id = pg_temp.id('thesis') and sys_to is null;
insert into public.evidence (subject_version_id, cited_chunk_id, quote) select pg_temp.id('first'), id, 'first words' from public.source_chunks where source_id = pg_temp.id('src');
reset role;
select tests.clock('2026-06-02 09:00+00');
select tests.as_user('noura');
select public.record_change(pg_temp.id('thesis'), 'update', 'الرسالة', 'سُلّمت', '2026-06-01', null, 'done');
reset role;
select tests.clock('2026-06-03 09:00+00');
select tests.as_user('noura');
select public.record_change(pg_temp.id('thesis'), 'update', 'الرسالة', 'نوقشت', '2026-03-01', '2026-04-01', 'in between');
select is((select count(*)::int from public.memory_versions where memory_id = pg_temp.id('thesis') and sys_to is null and change_type = 'carry' and valid_from < '2026-06-01'), 2, 'the first version now stands in two parts');
select ok((select bool_and((select count(*) = 1 and min(e.quote) = 'first words' from public.evidence_for(v.id) e)) from public.memory_versions v
  where v.memory_id = pg_temp.id('thesis') and v.sys_to is null and v.change_type = 'carry' and v.valid_from < '2026-06-01'), 'each part leads to the evidence of the first version');
select is((select count(*)::int from public.evidence_for((select id from public.memory_versions where memory_id = pg_temp.id('thesis') and sys_to is null and change_type = 'update' and valid_from = '2026-06-01'))), 0, 'a changed version does not borrow it');
select is((select count(*)::int from public.evidence_for(pg_temp.id('first'), null, '2026-05-01')), 0, 'nothing before it was recorded');
reset role;
select tests.as_user('omar');
select is((select count(*)::int from public.evidence_for(pg_temp.id('first'))), 0, 'and nothing for another person');
select * from finish();
rollback;
