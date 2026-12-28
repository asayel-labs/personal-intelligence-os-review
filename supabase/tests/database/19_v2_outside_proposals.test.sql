-- A tool may suggest and nothing more; reading and suggesting are separate; one tool's text stays its owner's.
begin;
set search_path = public, extensions, tests;
select no_plan();
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.connect(app text, scopes text[]) returns void language plpgsql as $$
begin
  perform public.mcp_consent('https://claude.ai/oauth/' || app, app, 'claude.ai', 'http://localhost/callback', repeat('c', 43), 'res', scopes, pg_temp.h('code' || app));
  perform tests.as_anon();
  perform public.mcp_exchange(pg_temp.h('code' || app), 'https://claude.ai/oauth/' || app, 'http://localhost/callback', repeat('c', 43), 'res', pg_temp.h(app), pg_temp.h('r' || app));
end $$;
create function pg_temp.item(t text, extra jsonb default '{}') returns jsonb language sql as $$ select jsonb_build_object('kind', 'goal', 'title', t, 'content', 'content of ' || t, 'basis', 'said', 'quote', 'I want ' || t) || extra $$;
create function pg_temp.send(app text, variadic items jsonb[]) returns jsonb language sql as $$ select public.mcp_propose(pg_temp.h(app), 'res', to_jsonb(items)) $$;
select tests.clock('2026-06-01 09:00+00');
select tests.as_user('noura');
select public.create_memory('goal', 'Thesis', 'finish the thesis', '2026-01-01');
update public.memories set external_access = 'shared';
create temp table before_all on commit drop as select (select count(*) from public.memories) m, (select count(*) from public.memory_versions) v, (select count(*) from public.proposals) p;
grant all on before_all to anon, authenticated;

select throws_ok($$select pg_temp.connect('x', array['evidence:read', 'knowledge:propose'])$$, '22023', null, 'evidence without reading makes no sense');
select throws_ok($$select pg_temp.connect('x', array[]::text[])$$, '22023', null, 'no permission is no consent');
select throws_ok($$select pg_temp.connect('x', array['knowledge:write'])$$, '22023', null, 'there is still no permission to write');
select tests.as_user('noura'); select pg_temp.connect('reader', array['knowledge:read']);
select tests.as_user('noura'); select pg_temp.connect('sender', array['knowledge:propose']);
select tests.as_user('noura'); select pg_temp.connect('both', array['knowledge:read', 'knowledge:propose']);

select tests.as_anon();
select is(pg_temp.send('reader', pg_temp.item('a')) ->> 'error', 'propose_scope', 'a reader cannot suggest');
select is(public.mcp_search(pg_temp.h('sender'), 'res', 'thesis') ->> 'error', 'unauthorized', 'a tool that may only suggest reads nothing');
select is(public.mcp_status(pg_temp.h('sender'), 'res') -> 'scopes', '["knowledge:propose"]', 'though it is connected');
select is(pg_temp.send('nobody', pg_temp.item('a')) ->> 'error', 'unauthorized', 'an unknown token sends nothing');
select is(pg_temp.send('sender', pg_temp.item('a'), pg_temp.item('b')), '{"received": 2}', 'two suggestions are received');
select is(pg_temp.send('both', pg_temp.item('a'), pg_temp.item('c')), '{"received": 2}', 'a repeat from another tool gets the same answer');
select throws_ok($$select pg_temp.send('both', pg_temp.item('x', '{"basis": "certain"}'))$$, '23514', null, 'whose words they are must be stated');
select throws_ok($$select pg_temp.send('both', pg_temp.item(repeat('x', 201)))$$, '23514', null, 'long titles are refused');
select throws_ok($$select public.mcp_propose(pg_temp.h('both'), 'res', '[]')$$, '22023', null, 'nothing is not a suggestion');
select throws_ok($$select * from public.mcp_submissions$$, '42501', null, 'a tool cannot read what was sent');
select tests.as_user('noura');
select is((select count(*)::int from public.mcp_submissions), 3, 'the same text is kept once');
select is((select row(sent, kept)::text from public.mcp_requests where tool = 'propose' and outcome = 'ok' order by sent desc, kept limit 1), '(2,1)', 'the log says how many were sent and how many were new');
select is((select row(count(*), (select count(*) from public.memory_versions), (select count(*) from public.proposals))::text from public.memories), (select row(m, v, p)::text from before_all), 'no knowledge and no proposal was written');
select throws_ok($$insert into public.mcp_submissions (user_id, grant_id, fingerprint, basis) select user_id, grant_id, repeat('a', 64), 'said' from public.mcp_submissions limit 1$$, '42501', null, 'a client cannot invent a suggestion');
select throws_ok($$update public.mcp_submissions set basis = 'said'$$, '42501', null, 'nor change whose words they are');
select lives_ok($$update public.mcp_submissions set state = 'done', outcome = 'proposed', kind = null, title = null, content = null, quote = null where title = 'a'$$, 'a handled one is emptied');
select tests.as_anon(); select pg_temp.send('sender', pg_temp.item('a'));
select tests.as_user('noura');
select is((select count(*)::int from public.mcp_submissions), 3, 'and does not come back');

-- Another person
select tests.as_user('omar');
select is((select count(*)::int from public.mcp_submissions), 0, 'another person sees none of it');
update public.mcp_submissions set state = 'working';
reset role;
select is((select count(*)::int from public.mcp_submissions where state = 'working'), 0, 'nor can they change it');
create temp table g on commit drop as select id from public.mcp_grants where client_name = 'both'; grant all on g to authenticated;
select tests.as_user('omar');
select throws_ok($$select public.set_mcp_scopes((select id from g), array['knowledge:read'])$$, 'P0002', null, 'nor change a tool''s permissions');

-- The owner changes permissions without connecting again
select tests.as_user('noura');
select throws_ok($$select public.set_mcp_scopes((select id from g), array['history:read'])$$, '22023', null, 'history needs reading');
select lives_ok($$select public.set_mcp_scopes((select id from g), array['knowledge:read'])$$, 'suggesting is switched off');
select tests.as_anon();
select is(pg_temp.send('both', pg_temp.item('d')) ->> 'error', 'propose_scope', 'and stops at once');
select ok(public.mcp_search(pg_temp.h('both'), 'res', 'thesis') ? 'results', 'while reading goes on');

-- Limits
select pg_temp.send('sender', pg_temp.item('l' || n)) from generate_series(1, 17) n;
select is(pg_temp.send('sender', pg_temp.item('l18'), pg_temp.item('l19')) ->> 'error', 'daily', 'twenty a day for each tool');
select tests.as_user('noura');
select is((select outcome from public.mcp_requests where outcome = 'limited'), 'limited', 'the owner can see that it was stopped');

-- One shared memory
select public.create_memory('goal', 'Before', 'x', '2026-01-01');
select is((select external_access from public.memories m join public.memory_versions v on v.memory_id = m.id where v.title = 'Before'), 'closed', 'new items stay closed by default');
update public.profiles set share_new = true;
select public.create_memory('goal', 'After', 'x', '2026-01-01');
select is((select external_access from public.memories m join public.memory_versions v on v.memory_id = m.id where v.title = 'After'), 'shared', 'once the owner says so, new items are shared');
insert into public.sources (kind, title, sha256, ai_access, provider) values ('connected', 'closed source', repeat('3', 64), 'private', 'ai_tool');
select public.create_memory('goal', 'From a private source', 'x', '2026-01-01', p_source_id => (select id from public.sources where title = 'closed source'));
select is((select row(ai_access, external_access)::text from public.memories m join public.memory_versions v on v.memory_id = m.id where v.title = 'From a private source'), '(private,closed)', 'an item from a private source is never shared');
select tests.as_user('omar'); select public.create_memory('goal', 'Omar', 'x', '2026-01-01');
select is((select external_access from public.memories), 'closed', 'one person''s choice is not another''s');
select * from finish();
rollback;
