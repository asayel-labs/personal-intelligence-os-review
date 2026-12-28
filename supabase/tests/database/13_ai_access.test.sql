-- Per-item AI access: default, allowed values, owner-only change, history untouched.
begin;
set search_path = public, extensions, tests;
select plan(10);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');

select tests.as_user('noura');
select public.create_memory('goal', 'هدف خاص', 'نص خاص لا يُرسل للنموذج.', '2026-12-04');
select is((select ai_access from public.memories m join public.memory_versions v on v.memory_id = m.id where v.title = 'هدف خاص'),
  'allowed', 'a new memory is AI-allowed by default');
select lives_ok($$update public.memories set ai_access = 'private' where id = (select memory_id from public.memory_versions where title = 'هدف خاص')$$,
  'the owner can mark a memory private');
select is((select ai_access from public.memories m join public.memory_versions v on v.memory_id = m.id where v.title = 'هدف خاص'),
  'private', 'the setting is stored');
select is((select count(*)::int from public.memory_versions v join public.memories m on m.id = v.memory_id where m.ai_access = 'private'),
  1, 'no version is created or changed by the setting (history untouched)');
select throws_ok($$update public.memories set ai_access = 'secret' where ai_access = 'private'$$,
  '23514', null, 'only allowed | private are accepted');
select throws_ok($$update public.memories set kind = 'fact' where ai_access = 'private'$$,
  '42501', null, 'no other column becomes writable');
select ok(exists(select 1 from public.knowledge_at() k join public.memories m on m.id = k.memory_id where m.ai_access = 'private'),
  'a private memory stays in the owner''s knowledge');
select ok(exists(select 1 from public.search_knowledge('خاص') where title = 'هدف خاص'),
  'a private memory stays findable by keyword search');
reset role;

select tests.as_user('omar');
update public.memories set ai_access = 'allowed' where ai_access = 'private';
select is((select count(*)::int from public.memories), 0, 'another user sees none of noura''s memories');
reset role;
select is((select ai_access from public.memories m join public.memory_versions v on v.memory_id = m.id where v.title = 'هدف خاص'),
  'private', 'another user cannot change the setting');

select * from finish();
rollback;
