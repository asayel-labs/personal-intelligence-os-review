-- 1510 · Kinds for the demo account's seeded conflicts.
-- The demo fixture's conflicts were seeded before conflicts had a kind, so they show as unclassified;
-- one of them (keep freelancing vs a stable-income goal) is a goal tension, yet read as a contradiction.
-- This migration (demo data only):
--   1. maps each seeded contradiction's fixed explanation text to its kind (private, immutable);
--   2. classifies the existing rows of the demo account `demo@example.com` only;
--   3. gives the same kinds to future seeds ("Reset demo"), for demo profiles only, on insert.
-- The generated seed migrations are not edited (they are applied history; scripts/demo stays in sync).
-- Kinds: logical = both cannot be true; temporal = collide in time;
-- decision = a decision or rule rules the plan out; goal_tension = works against a goal.

create function private.demo_conflict_kind(p_explanation text) returns public.conflict_kind
language sql immutable set search_path = '' as $$
  select (case p_explanation
    when 'نطاق المشروع المسجّل مساعد محادثة، بينما تقول المشرفة إن مساعدات المحادثة خارج النطاق.' then 'decision'  -- c-scope
    when 'الموعد المسجّل 15 ديسمبر، والمشرفة تقول 8 ديسمبر.' then 'logical'  -- c-deadline
    when 'السعر المسجّل 150 ريالاً، والفاتورة تذكر 180 ريالاً منذ 1 أغسطس.' then 'logical'  -- c-rate
    when 'README المشروع ما زال يذكر Firebase، بينما القرار الحالي Supabase مع pgvector.' then 'logical'  -- c-readme
    when 'سجلٌّ يقول إن ريم مؤلفة مشاركة، ورسالتها تنفي ذلك.' then 'logical'  -- c-coauthor
    when 'البدء بدوام كامل في 1 ديسمبر يقع في أسبوع التسليم (8 ديسمبر).' then 'temporal'  -- c-start
    when 'طلب عمل جديد في ديسمبر يخالف قرار عدم قبول مشاريع جديدة في ديسمبر.' then 'decision'  -- c-phase2
    when 'هدف نشر الورقة قد يتطلب عملاً في ديسمبر يخالف قرار عدم قبول مشاريع جديدة.' then 'goal_tension'  -- c-paper
    when 'قرار الاستمرار في العمل الحر يعني دخلاً متغيراً، بينما الهدف دخل شهري ثابت.' then 'goal_tension'  -- c-income
  end)::public.conflict_kind
$$;
revoke all on function private.demo_conflict_kind(text) from public, anon, authenticated, service_role;

-- 2. Existing rows, demo account only. guard_conflicts treats the kind as identity and rejects any
-- UPDATE of it, so the guard is disabled for this one statement inside the migration's transaction
-- (DISABLE TRIGGER takes an ACCESS EXCLUSIVE lock: no other session can write meanwhile) and
-- re-enabled before commit. Only rows with no kind, relation contradicts, an explanation from the
-- fixture, and an owner whose profile is_demo and whose e-mail is the demo account's are touched.
alter table public.conflicts disable trigger guard;
update public.conflicts c
   set kind = private.demo_conflict_kind(c.explanation)
 where c.kind is null
   and c.relation = 'contradicts'
   and private.demo_conflict_kind(c.explanation) is not null
   and c.user_id = (select u.id from auth.users u where u.email = 'demo@example.com')
   and exists (select 1 from public.profiles p where p.user_id = c.user_id and p.is_demo);
alter table public.conflicts enable trigger guard;

-- 3. Future seeds: on insert into a demo profile's account, a seeded contradiction with no kind takes
-- the fixture's kind. A non-demo account is never touched; an explicit kind is never overridden.
-- SECURITY DEFINER — justification: it runs inside every client's conflict insert (flag_conflict is
-- SECURITY INVOKER) and must call private.demo_conflict_kind, which no client role may execute. It
-- only reads profiles.is_demo for NEW.user_id (already forced to auth.uid() by the insert policy)
-- and may only set NEW.kind; it writes nothing else and is not callable directly.
create function private.demo_conflict_kind_on_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind is null and new.relation = 'contradicts'
     and private.demo_conflict_kind(new.explanation) is not null
     and exists (select 1 from public.profiles p where p.user_id = new.user_id and p.is_demo) then
    new.kind := private.demo_conflict_kind(new.explanation);
  end if;
  return new;
end $$;
revoke all on function private.demo_conflict_kind_on_insert() from public, anon, authenticated, service_role;
create trigger demo_kind before insert on public.conflicts
  for each row execute function private.demo_conflict_kind_on_insert();
