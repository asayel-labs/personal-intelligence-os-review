-- Label & domain overrides, narrative cache — ownership, append-only,
-- user-over-AI precedence, history untouched, deletion covers the cache.
begin;
set search_path = public, extensions, tests;
select plan(24);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');

select tests.as_user('noura');
select public.create_memory('project', 'مشروع التخرج', 'مساعد محادثة لتسجيل المقررات.', '2026-01-01');
select public.record_change((select memory_id from public.memory_versions where title = 'مشروع التخرج' limit 1),
  'update', 'مشروع التخرج', 'بحث دلالي في لوائح القسم.', '2026-08-05', null, 'تغيّر النطاق');
create temp table ids on commit drop as
  select (select memory_id from public.memory_versions where title = 'مشروع التخرج' limit 1) as mem,
         (select id from public.memory_versions where content = 'بحث دلالي في لوائح القسم.') as ver;
grant select on ids to authenticated;
select is((select count(*)::int from public.memory_versions where memory_id = (select mem from ids)), 3,
  'baseline: create + carry + update');

-- Labels
select lives_ok($$select public.set_change_label((select ver from ids), 'world_change', 'ai')$$, 'an AI label can be stored');
select is((select method from public.version_labels where version_id = (select ver from ids) and sys_to is null), 'ai', 'the current label is AI-suggested');
select lives_ok($$select public.set_change_label((select ver from ids), 'correction')$$, 'the owner relabels');
select is((select label::text || '/' || method from public.version_labels where version_id = (select ver from ids) and sys_to is null),
  'correction/user', 'the owner''s label is current');
select is((select count(*)::int from public.version_labels where version_id = (select ver from ids)), 2, 'the earlier label stays as history');
select is(public.set_change_label((select ver from ids), 'world_change', 'ai'), null::uuid, 'an AI suggestion never overwrites the owner''s label');
select is((select label::text from public.version_labels where version_id = (select ver from ids) and sys_to is null), 'correction', 'still the owner''s label');
select throws_ok($$update public.version_labels set label = 'rewording' where version_id = (select ver from ids) and sys_to is null$$,
  '42501', null, 'a label row cannot be edited (only closed)');
select throws_ok($$update public.version_labels set sys_to = now() where version_id = (select ver from ids) and sys_to is not null$$,
  '42501', null, 'a closed label is history');
select throws_ok($$select public.set_change_label((select ver from ids), 'rewording', 'system')$$, '22023', null, 'unknown method refused');
select is((select count(*)::int from public.memory_versions where memory_id = (select mem from ids)), 3, 'labels never create or change versions');

-- Domains
select lives_ok($$select public.set_memory_domain((select mem from ids), 'career')$$, 'the owner sets a domain');
select lives_ok($$select public.set_memory_domain((select mem from ids), 'projects')$$, 'and changes it');
select is((select string_agg(domain::text, ',' order by sys_from, sys_to nulls last) from public.memory_facets where memory_id = (select mem from ids)),
  'career,projects', 'both rows kept; one current');
select is((select count(*)::int from public.memory_facets where memory_id = (select mem from ids) and sys_to is null), 1, 'exactly one current domain');

-- Narrative cache
select lives_ok(format($$insert into public.evolution_narratives (selection_key, input_hash, locale, claims, cites)
  values ('all', repeat('a', 64), 'ar', '[]', '[{"id": "%s"}]')$$, (select ver from ids)), 'a narrative is cached');
select throws_ok($$update public.evolution_narratives set claims = '[{"text":"x"}]'$$, '42501', null, 'a narrative cannot be edited');
select throws_ok($$insert into public.evolution_narratives (selection_key, input_hash, locale, claims) values ('all', 'nothex', 'ar', '[]')$$,
  '23514', null, 'input hash must be a sha256 hex');
reset role;

-- Isolation
select tests.as_user('omar');
select is((select count(*)::int from public.version_labels) + (select count(*)::int from public.memory_facets)
        + (select count(*)::int from public.evolution_narratives), 0, 'another user sees no labels, domains or narratives');
select throws_ok(format($$select public.set_change_label('%s', 'rewording')$$, (select ver from ids)),
  'P0002', null, 'another user cannot label a version that is not theirs (reads as not found)');
reset role;
select tests.as_anon();
select throws_ok($$select count(*) from public.version_labels$$, '42501', null, 'anon has no access');
reset role;

-- Deletion covers derived data
select tests.as_user('noura');
select lives_ok($$select public.delete_memory((select mem from ids))$$, 'the owner deletes the memory');
select is((select count(*)::int from public.version_labels) + (select count(*)::int from public.memory_facets)
        + (select count(*)::int from public.evolution_narratives), 0, 'labels, domains and the narrative that used it are gone');
reset role;

select * from finish();
rollback;
