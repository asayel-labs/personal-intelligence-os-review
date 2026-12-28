-- Kinds + inference status; Arabic-aware search (index and query normalised, text kept).
begin;
set search_path = public, extensions, tests;
select plan(16);
select tests.share_tap();
select tests.create_user('noura');
select tests.create_user('omar');

-- ── Kinds and status ───────────────────────────────────────────────────────
select tests.as_user('noura');
select lives_ok($$select public.create_memory('interest', 'التصميم', 'تهتم بالتصميم والفنون.', '2026-12-03')$$, 'interest kind is accepted');
select lives_ok($$select public.create_memory('preference', 'البساطة', 'تفضّل الطابع البسيط.', '2026-12-03')$$, 'preference kind is accepted');
select lives_ok($$select public.create_memory('lesson', 'درس التسليم', 'تحديد معيار كفاية التسليم يسرّع الإنجاز.', '2026-12-03', null, 'inference')$$,
  'lesson kind with the inference status is accepted');
select is((select epistemic_status::text from public.memory_versions v join public.memories m on m.id = v.memory_id where m.kind = 'lesson'),
  'inference', 'inference is stored as its own status, not mapped to belief');

-- ── Normaliser ─────────────────────────────────────────────────────────────
reset role;
select is(private.ar_search_norm('المَشْرُوعُ'), 'مشروع', 'diacritics and the article are removed');
select is(private.ar_search_norm('أحمد إلى آخر'), 'احمد الي اخر', 'alef forms and alef maqsura are unified; short words keep their letters');
select is(private.ar_search_norm('مدرسة'), 'مدرسه', 'taa marbuta folds to haa');
select is(private.ar_search_norm('العقـــل ٣'), 'عقل 3', 'tatweel removed, Arabic-Indic digits folded');
select is(private.ar_search_norm('وبالمشروع والمشروع Project'), 'وبالمشروع مشروع Project',
  'only one prefix is dropped (و+بال stays a distinct form); Latin text untouched');
select is(private.ar_search_norm(null), null, 'null in, null out');

-- ── Search ─────────────────────────────────────────────────────────────────
select tests.as_user('noura');
select public.create_memory('project', 'مشروع التخرّج', 'المشروعُ يعتمد على حسّاسات الرطوبة في المدرسة.', '2026-12-03');
select ok(exists(select 1 from public.search_knowledge('مشروع') where title = 'مشروع التخرّج'), 'a query without the article finds the word with it');
select ok(exists(select 1 from public.search_knowledge('المدرسه') where title = 'مشروع التخرّج'), 'ة/ه and the article do not block a match');
select ok(exists(select 1 from public.search_knowledge('حساسات') where title = 'مشروع التخرّج'), 'diacritics in the stored text do not block a match');
select is((select content from public.memory_versions where title = 'مشروع التخرّج'),
  'المشروعُ يعتمد على حسّاسات الرطوبة في المدرسة.', 'the stored text is unchanged (diacritics kept)');
reset role;

select tests.as_user('omar');
select is((select count(*)::int from public.search_knowledge('مشروع')), 0, 'another user finds none of noura''s knowledge');
reset role;
select is(has_function_privilege('anon', 'private.ar_search_norm(text)', 'execute'), false, 'anon cannot execute the normaliser');

select * from finish();
rollback;
