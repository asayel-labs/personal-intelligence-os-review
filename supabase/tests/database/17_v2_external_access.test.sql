-- What an outside tool can and cannot get. Sharing is closed by default, separate from
-- AI access; nothing unshared shows up through search, links, evidence, contradictions, history or the past.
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
create function pg_temp.mem(k text, t text, c text) returns void language plpgsql as $$
declare r record; begin
  select * into r from public.create_memory('goal', t, c, '2026-01-01');
  insert into ids values (k, r.memory_id), (k || '_v', r.version_id);
end $$;
create function pg_temp.consent(app text, code text, scopes text[] default array['knowledge:read', 'evidence:read', 'history:read']) returns void language sql as $$
  select public.mcp_consent('https://claude.ai/oauth/' || app, app, 'claude.ai', 'http://localhost/callback', repeat('c', 43), 'res', scopes, pg_temp.h(code)) $$;
create function pg_temp.swap(app text, code text, a text, r text, challenge text default repeat('c', 43), res text default 'res') returns boolean language sql as $$
  select (public.mcp_exchange(pg_temp.h(code), 'https://claude.ai/oauth/' || app, 'http://localhost/callback', challenge, res, pg_temp.h(a), pg_temp.h(r)) ->> 'ok')::boolean $$;
create function pg_temp.search(tok text, q text, sys timestamptz default null) returns jsonb language sql as $$ select public.mcp_search(pg_temp.h(tok), 'res', q, null, null, sys, null) $$;
create function pg_temp.fetch(tok text, k text, sys timestamptz default null) returns jsonb language sql as $$ select public.mcp_fetch(pg_temp.h(tok), 'res', pg_temp.id(k), sys, null) $$;

-- ── Knowledge ───────────────────────────────────────────────────────────────
select tests.clock('2026-06-01 09:00+00');
select tests.as_user('omar');
select pg_temp.mem('omar', 'Omar shared', 'thesis of omar OMARMARK');
update public.memories set external_access = 'shared';
select tests.as_user('noura');
select pg_temp.mem('open', 'Thesis', 'Finish the thesis FIRSTTEXT');
select pg_temp.mem('open2', 'Paper', 'Publish the paper about the thesis');
select pg_temp.mem('closed', 'Closed plan', 'thesis CLOSEDMARK');
select pg_temp.mem('secret', 'Private matter', 'thesis SECRETMARK');
update public.memories set ai_access = 'private' where id = pg_temp.id('secret');
select public.create_link(pg_temp.id('open'), pg_temp.id('open2'), 'advances_goal', 'Same work');
select public.create_link(pg_temp.id('open'), pg_temp.id('closed'), 'relates_to', 'LINKCLOSED');
select public.create_link(pg_temp.id('secret'), pg_temp.id('open'), 'relates_to', 'LINKSECRET');
select public.flag_conflict(pg_temp.id('open_v'), pg_temp.id('open2_v'), 'contradicts', 'x', 'user');
select public.flag_conflict(pg_temp.id('open_v'), pg_temp.id('closed_v'), 'contradicts', 'CONFLICTCLOSED', 'user');
with s as (insert into public.sources (kind, title, sha256, ai_access) values
  ('note', 'Good source', repeat('1', 64), 'allowed'), ('note', 'PRIVATESOURCE', repeat('2', 64), 'private') returning id, title),
c as (insert into public.source_chunks (source_id, idx, content, char_start, char_end)
  select s.id, i, format('%s text %s', s.title, i), i * 100, i * 100 + 50 from s, generate_series(0, 1) i returning id, source_id, idx)
insert into ids select case when s.title = 'Good source' then 'good' else 'bad' end || c.idx, c.id from c join s on s.id = c.source_id;
insert into public.evidence (subject_version_id, cited_chunk_id, quote) values
  (pg_temp.id('open_v'), pg_temp.id('good0'), 'GOODQUOTE'), (pg_temp.id('open_v'), pg_temp.id('bad0'), 'BADQUOTE'),
  (pg_temp.id('open_v'), pg_temp.id('good1'), 'MIXEDQUOTE'), (pg_temp.id('secret_v'), pg_temp.id('good1'), 'x');
insert into public.evidence (subject_version_id, cited_version_id, quote) values
  (pg_temp.id('open_v'), pg_temp.id('open2_v'), 'ITEMQUOTE'), (pg_temp.id('open_v'), pg_temp.id('closed_v'), 'CLOSEDQUOTE');

-- ── Sharing is its own permission ───────────────────────────────────────────
select is((select count(*)::int from public.memories where external_access <> 'closed'), 0, 'everything is closed until the owner shares it');
update public.memories set external_access = 'shared' where id in (pg_temp.id('open'), pg_temp.id('open2'), pg_temp.id('secret'));
select is((select external_access from public.memories where id = pg_temp.id('secret')), 'closed', 'an item closed to AI cannot be shared');
update public.memories set ai_access = 'private' where id = pg_temp.id('open2');
select is((select external_access from public.memories where id = pg_temp.id('open2')), 'closed', 'closing an item to AI stops sharing it');
update public.memories set ai_access = 'allowed' where id = pg_temp.id('open2');
select is((select external_access from public.memories where id = pg_temp.id('open2')), 'closed', 'opening it to AI does not share it again');
update public.memories set external_access = 'shared' where id = pg_temp.id('open2');
select throws_ok($$update public.memories set external_access = 'public'$$, '23514', null, 'no other value is accepted');

-- ── Consent and tokens ──────────────────────────────────────────────────────
select throws_ok($$select pg_temp.consent('claude', 'c0', array['evidence:read'])$$, '22023', null, 'consent needs the basic permission');
select throws_ok($$select pg_temp.consent('claude', 'c0', array['knowledge:read', 'knowledge:write'])$$, '22023', null, 'there is no permission to write');
select lives_ok($$select pg_temp.consent('claude', 'c1')$$, 'the owner consents');
select throws_ok($$select * from private.mcp_codes$$, '42501', null, 'codes cannot be read by a client');
select throws_ok($$select * from private.mcp_tokens$$, '42501', null, 'tokens cannot be read by a client');
select throws_ok($$insert into public.mcp_grants (user_id, client_id, client_name, client_host, scopes, expires_at) values (auth.uid(), 'x', 'x', 'x', array['knowledge:read'], now())$$, '42501', null, 'a grant cannot be made without the exchange');
select tests.as_anon();
select throws_ok($$select pg_temp.consent('claude', 'cx')$$, '42501', null, 'nobody consents without a session');
select ok(not pg_temp.swap('claude', 'nope', 'a', 'r'), 'an unknown code gives nothing');
select ok(not pg_temp.swap('claude', 'c1', 'a', 'r', repeat('d', 43)), 'the wrong verifier gives nothing');
select ok(not pg_temp.swap('claude', 'c1', 'a', 'r'), 'and it used the code up');
select tests.as_user('noura');
select pg_temp.consent('claude', 'c2'); select pg_temp.consent('claude', 'c3'); select pg_temp.consent('claude', 'c4'); select pg_temp.consent('claude', 'c5');
select tests.as_anon();
select ok(not pg_temp.swap('other', 'c2', 'a', 'r'), 'another app cannot use the code');
select ok(not pg_temp.swap('claude', 'c3', 'a', 'r', repeat('c', 43), 'elsewhere'), 'nor can it be used for another resource');
select ok(pg_temp.swap('claude', 'c4', 'a1', 'r1'), 'the right request gets its tokens');
select is(public.mcp_status(pg_temp.h('a1'), 'res') ->> 'client_id', 'https://claude.ai/oauth/claude', 'the token works');
select is(public.mcp_status(pg_temp.h('a1'), 'elsewhere'), null, 'only for the resource it was issued for');
select is(public.mcp_status(pg_temp.h('r1'), 'res'), null, 'a refresh token is not an access token');
select ok(not pg_temp.swap('claude', 'c4', 'a9', 'r9'), 'a code used twice is refused');
select is(public.mcp_status(pg_temp.h('a1'), 'res'), null, 'and ends what it had given');
select ok(pg_temp.swap('claude', 'c5', 'a2', 'r2'), 'a new code works');

-- ── What is served ──────────────────────────────────────────────────────────
select is((select jsonb_agg(x ->> 'title' order by x ->> 'title') from jsonb_array_elements(pg_temp.search('a2', 'thesis') -> 'results') x), '["Paper", "Thesis"]', 'search returns shared items of this owner only');
select is(pg_temp.search('a2', 'CLOSEDMARK or SECRETMARK or OMARMARK') -> 'results', '[]', 'the words of an unshared item find nothing');
select is(jsonb_array_length(public.mcp_search(pg_temp.h('a2'), 'res', 'nothinglikeit', null, array['goal']::public.memory_kind[]) -> 'results'), 2, 'a question about the owner reads kinds, shared items only');
insert into ids values ('ghost', gen_random_uuid());
select is(pg_temp.fetch('a2', 'closed'), pg_temp.fetch('a2', 'ghost'), 'an unshared item answers like one that does not exist');
select is(pg_temp.fetch('a2', 'secret') ->> 'error', 'not_found', 'a private item is not served');
select is(pg_temp.fetch('a2', 'omar') ->> 'error', 'not_found', 'nor another person''s, though that person shared it');
create temp table got on commit drop as select pg_temp.fetch('a2', 'open') -> 'item' as j;
select ok((select j ->> 'content' like '%FIRSTTEXT%' from got), 'a shared item is served in full');
select is((select j -> 'related' from got), jsonb_build_array(jsonb_build_object('id', pg_temp.id('open2'), 'title', 'Paper', 'relation', 'advances_goal', 'direction', 'outgoing', 'reason', 'Same work')), 'a relation is served only when both ends are shared');
select is((select jsonb_array_length(j -> 'contradicts') from got), 1, 'so is a contradiction');
select is((select jsonb_agg(e ->> 'quote' order by e ->> 'quote') from got, jsonb_array_elements(j -> 'evidence') e), '["GOODQUOTE", "ITEMQUOTE"]', 'quotes: not from a private source, a chunk behind a private item, or an unshared item');
select ok((select j::text !~ 'CLOSED|SECRET|PRIVATE|BADQUOTE|MIXED|Private matter|Closed plan' from got), 'nothing in the answer betrays the rest');
select is((select count(*)::int from got, jsonb_each(j) where key in ('user_id', 'email', 'embedding')), 0, 'no account data');

-- ── Time ────────────────────────────────────────────────────────────────────
reset role; select tests.clock('2026-08-01 09:00+00');
select tests.as_user('noura');
select lives_ok($$select public.record_change(pg_temp.id('open'), 'update', 'Thesis', 'Thesis submitted SECONDTEXT', '2026-08-01', p_reason => 'Submitted')$$, 'the item changes');
reset role;
create temp table before_reads on commit drop as select (select count(*) from public.memory_versions) v, (select count(*) from public.memory_links) l, (select count(*) from public.evidence) e, (select count(*) from public.memories) m;
update private.mcp_tokens set expires_at = '2026-12-01';
update public.mcp_grants set expires_at = '2026-12-01';
select tests.as_anon();
select ok(pg_temp.fetch('a2', 'open') #>> '{item,content}' like '%SECONDTEXT%', 'now: the new text');
select ok(pg_temp.fetch('a2', 'open', '2026-07-01') #>> '{item,content}' like '%FIRSTTEXT%', 'as of July: the old text');
select ok(pg_temp.fetch('a2', 'open', '2026-07-01')::text !~ 'SECONDTEXT|2026-08-01', 'and no trace of what was recorded later');
select is(pg_temp.fetch('a2', 'open', '2026-01-01') ->> 'error', 'not_found', 'before it was recorded there is nothing');
select ok(pg_temp.fetch('a2', 'open') #>> '{item,history}' ~ 'FIRSTTEXT', 'history shows the earlier version');
select is((select jsonb_agg(c ->> 'title') from jsonb_array_elements(public.mcp_changes(pg_temp.h('a2'), 'res', '2026-07-15', '2026-08-15') -> 'changes') c), '["Thesis"]', 'what changed in a period');
select ok(public.mcp_changes(pg_temp.h('a2'), 'res', '2025-01-01', '2026-12-31')::text !~ 'CLOSEDMARK|SECRETMARK|OMARMARK', 'changes: shared items only');

-- ── Narrow permission ───────────────────────────────────────────────────────
select tests.as_user('noura'); select pg_temp.consent('narrow', 'n1', array['knowledge:read']);
select tests.as_anon(); select pg_temp.swap('narrow', 'n1', 'na', 'nr');
select ok(not (pg_temp.fetch('na', 'open') -> 'item' ?| array['evidence', 'history']), 'without those permissions: no evidence, no history');
select is(pg_temp.fetch('na', 'open', '2026-07-01') ->> 'error', 'scope', 'no reading of the past');
select is(pg_temp.search('na', 'thesis', '2026-07-01') ->> 'error', 'scope', 'in search too');
select is(public.mcp_changes(pg_temp.h('na'), 'res', '2026-01-01', '2026-12-01') ->> 'error', 'scope', 'nor changes');

-- ── Unsharing, refresh, revocation ──────────────────────────────────────────
select tests.as_user('noura'); update public.memories set external_access = 'closed' where id = pg_temp.id('open2');
select tests.as_anon();
select ok(pg_temp.fetch('a2', 'open')::text !~ 'Paper|ITEMQUOTE', 'an item closed again disappears at once, from relations and quotes too');
select ok(pg_temp.fetch('a2', 'open', '2026-07-01')::text !~ 'Paper', 'and from the past');
select ok((public.mcp_refresh(pg_temp.h('r2'), 'https://claude.ai/oauth/claude', pg_temp.h('a3'), pg_temp.h('r3')) ->> 'ok')::boolean, 'a refresh token gives a new pair');
select ok((public.mcp_refresh(pg_temp.h('r2'), 'https://claude.ai/oauth/claude', pg_temp.h('a4'), pg_temp.h('r4')) ->> 'ok')::boolean, 'a retry within 30 seconds is allowed');
select ok(not (public.mcp_refresh(pg_temp.h('r3'), 'https://claude.ai/oauth/other', pg_temp.h('a5'), pg_temp.h('r5')) ->> 'ok')::boolean, 'another app cannot refresh');
reset role; select tests.clock('2026-08-01 09:05+00'); select tests.as_anon();
select ok(not (public.mcp_refresh(pg_temp.h('r2'), 'https://claude.ai/oauth/claude', pg_temp.h('a6'), pg_temp.h('r6')) ->> 'ok')::boolean, 'an old refresh token used again is refused');
select is(pg_temp.search('a3', 'thesis') ->> 'error', 'unauthorized', 'and ends the grant');
select tests.as_user('omar');
select is((select count(*)::int from public.mcp_grants) + (select count(*)::int from public.mcp_requests), 0, 'another person sees no grant and no log');
reset role; insert into ids select 'grant', id from public.mcp_grants where client_name = 'narrow';
select tests.as_user('omar');
select throws_ok($$select public.revoke_mcp_grant(pg_temp.id('grant'))$$, 'P0002', null, 'nor can they end it');
select tests.as_user('noura');
select throws_ok($$update public.mcp_grants set revoked_at = null$$, '42501', null, 'a grant cannot be brought back');
select throws_ok($$delete from public.mcp_requests$$, '42501', null, 'the log cannot be edited');
select ok((select count(*) > 3 and bool_and(cardinality(items) <= 60) from public.mcp_requests), 'reads are logged by id');
select lives_ok($$select public.revoke_mcp_grant(pg_temp.id('grant'))$$, 'the owner ends access');
select tests.as_anon();
select is(pg_temp.search('na', 'thesis') ->> 'error', 'unauthorized', 'effective on the next request');
select ok(not (public.mcp_refresh(pg_temp.h('nr'), 'https://claude.ai/oauth/narrow', pg_temp.h('a7'), pg_temp.h('r7')) ->> 'ok')::boolean, 'and it cannot be refreshed');

-- ── Expiry, limits, giving up ───────────────────────────────────────────────
select tests.as_user('noura'); select pg_temp.consent('late', 'l1'); select pg_temp.consent('late', 'l2');
select tests.as_anon(); select pg_temp.swap('late', 'l1', 'la', 'lr');
reset role; select tests.clock('2026-08-01 09:11+00'); select tests.as_anon();
select ok(not pg_temp.swap('late', 'l2', 'x', 'y'), 'a code is good for five minutes');
reset role; select tests.clock('2026-08-01 10:06+00'); select tests.as_anon();
select is(pg_temp.search('la', 'thesis') ->> 'error', 'unauthorized', 'an access token is good for an hour');
select ok((public.mcp_refresh(pg_temp.h('lr'), 'https://claude.ai/oauth/late', pg_temp.h('lb'), pg_temp.h('ls')) ->> 'ok')::boolean, 'then it is refreshed');
select count(pg_temp.search('lb', 'thesis')) from generate_series(1, 60);
select is(pg_temp.search('lb', 'thesis') ->> 'error', 'limited', 'sixty reads a minute');
select lives_ok($$select public.mcp_forget(pg_temp.h('ls'))$$, 'the app gives up its access');
select is(public.mcp_status(pg_temp.h('lb'), 'res'), null, 'and has none');
reset role; update public.profiles set is_demo = true where user_id = tests.uid('omar');
select tests.as_user('omar');
select throws_ok($$select pg_temp.consent('claude', 'o1')$$, '42501', null, 'the shared demo account cannot be opened to outside tools');
reset role;
select is((select row((select count(*) from public.memory_versions), (select count(*) from public.memory_links), (select count(*) from public.evidence), (select count(*) from public.memories))::text), (select row(v, l, e, m)::text from before_reads), 'after all the reading, nothing was written to knowledge');
select * from finish();
rollback;
