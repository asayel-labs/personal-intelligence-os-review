-- Demo account: what outside assistants sent. Synthetic, like the rest of the persona "Noura".
-- The shared demo account cannot connect Claude or ChatGPT, so its Inbox never showed what arrives from them.
-- "Reset demo" now also adds three written-by-hand arrivals, in the exact shape lib/external/receive.ts stores
-- (source ai_tool, connector batch, verbatim quote): one approved in December, two waiting for a decision.
-- It also re-types one seeded proposal: a dated commitment was stored as a Council decision, a type the Inbox
-- does not list, so Today counted five waiting items and the Inbox showed four.
-- No existing account changes until its own reset; only profiles.is_demo accounts can call it.

create function private.demo_arrival(p_user uuid, p_tool text, p_day text, p_quote text, p_type public.proposal_type, p_payload jsonb) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_text text := format(E'أرسله %s في %s\nكلام صاحب الحساب كما نقله %s:\n%s\nصياغة %s:\n%s\n%s', p_tool, p_day, p_tool, p_quote, p_tool, p_payload ->> 'title', p_payload ->> 'content');
  v_source uuid;
  v_chunk uuid;
  v_batch uuid;
  v_id uuid;
begin
  insert into public.sources (user_id, kind, provider, title, mime, sha256, byte_size)
    values (p_user, 'connected', 'ai_tool', format('محادثة مع %s بتاريخ %s', p_tool, p_day), 'text/plain', encode(sha256(convert_to(v_text, 'UTF8')), 'hex'), octet_length(v_text))
    returning id into v_source;
  insert into public.source_chunks (user_id, source_id, idx, content, char_start, char_end) values (p_user, v_source, 0, v_text, 0, char_length(v_text)) returning id into v_chunk;
  insert into public.review_batches (user_id, origin, title) values (p_user, 'connector', p_tool || ' · من محادثاتك') returning id into v_batch;
  insert into public.proposals (user_id, batch_id, type, origin, source_id, payload, rationale)
    values (p_user, v_batch, p_type, 'connector', v_source, p_payload || jsonb_build_object('source_id', v_source, 'basis', 'said', 'tool', p_tool), 'من ' || p_tool)
    returning id into v_id;
  insert into public.evidence (user_id, subject_proposal_id, cited_chunk_id, quote) values (p_user, v_id, v_chunk, p_quote);
  return v_id;
end $$;
revoke all on function private.demo_arrival(uuid, text, text, text, public.proposal_type, jsonb) from public, anon, authenticated, service_role;

-- Called only by reset_demo, right after seed_demo: same clock and identity rules as the seed.
create function private.seed_demo_arrivals(p_user uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  v_prev_clock timestamptz;
  v_prev_claims text := current_setting('request.jwt.claims', true);
  v_id uuid;
  v_new uuid;
  v_income record;
begin
  if not coalesce((select p.is_demo from public.profiles p where p.user_id = p_user), false) then
    raise exception 'demo seed refused: the target profile is not a demo account' using errcode = '42501';
  end if;
  select c.frozen_at into v_prev_clock from private.clock c;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);

  -- The commitment from the 28 November call, as an item that the Inbox lists.
  insert into private.clock (singleton, frozen_at) values (true, '2026-11-28T14:00:00Z') on conflict (singleton) do update set frozen_at = excluded.frozen_at;
  select x.id into v_id from public.proposals x where x.user_id = p_user and x.type = 'decision' and x.origin = 'inbox' and x.status = 'pending';
  if v_id is not null then
    insert into public.proposals (user_id, batch_id, type, origin, source_id, payload, rationale)
      select x.user_id, x.batch_id, 'memory', x.origin, x.source_id, x.payload || '{"kind": "decision", "epistemic_status": "decision"}', x.rationale from public.proposals x where x.id = v_id
      returning id into v_new;
    insert into public.evidence (user_id, subject_proposal_id, cited_chunk_id, quote)
      select e.user_id, v_new, e.cited_chunk_id, e.quote from public.evidence e where e.subject_proposal_id = v_id;
    delete from public.evidence where subject_proposal_id = v_id;
    delete from public.proposals where id = v_id;
  end if;

  update private.clock set frozen_at = '2026-12-12T17:00:00Z' where singleton;
  v_id := private.demo_arrival(p_user, 'Claude', '2026-12-12', 'أفتح الموقع بثلاث دراسات حالة فقط، والباقي أضيفه لاحقًا.', 'memory', jsonb_build_object(
    'kind', 'decision', 'epistemic_status', 'decision', 'title', 'إطلاق الموقع الشخصي بثلاث دراسات حالة',
    'content', 'يبدأ الموقع الشخصي بثلاث دراسات حالة، وتُضاف البقية بعد الإطلاق.', 'valid_from', '2026-12-12T00:00:00Z', 'valid_to', null, 'reason', null));
  update private.clock set frozen_at = '2026-12-12T18:00:00Z' where singleton;
  perform public.approve_proposal(v_id, null);

  update private.clock set frozen_at = '2026-12-20T16:00:00Z' where singleton;
  perform private.demo_arrival(p_user, 'Claude', '2026-12-20', 'أكتب أفضل في الصباح، فلا أحجز اجتماعات قبل الظهر.', 'memory', jsonb_build_object(
    'kind', 'preference', 'epistemic_status', 'fact', 'title', 'الصباح للكتابة والاجتماعات بعد الظهر',
    'content', 'أخصص الصباح للكتابة، ولا أحجز اجتماعات قبل الظهر.', 'valid_from', '2026-12-20T00:00:00Z', 'valid_to', null, 'reason', null));

  update private.clock set frozen_at = '2026-12-21T16:00:00Z' where singleton;
  select v.memory_id, v.version_no, v.valid_from, v.valid_to into v_income from public.memory_versions v join public.memories m on m.id = v.memory_id
    where v.user_id = p_user and m.kind = 'goal' and v.sys_to is null and v.title = 'دخل شهري ثابت لا يقل عن 12 ألف ريال';
  if v_income.memory_id is null then raise exception 'demo seed: the income goal is missing' using errcode = '55000'; end if;
  perform private.demo_arrival(p_user, 'ChatGPT', '2026-12-21', 'رفعت هدف الدخل إلى 15 ألف ريال شهريًا.', 'version', jsonb_build_object(
    'memory_id', v_income.memory_id, 'change_type', 'update', 'epistemic_status', 'plan', 'expected_version', v_income.version_no,
    'title', 'دخل شهري ثابت لا يقل عن 15 ألف ريال', 'content', 'هدف: دخل شهري مستقر لا يقل عن 15,000 ريال بحلول منتصف 2027.',
    'valid_from', '2026-12-21T00:00:00Z', 'valid_to', null, 'reason', 'تغيّر المصدر في ChatGPT', 'certain', true,
    'as_update', jsonb_build_object('valid_from', '2026-12-21T00:00:00Z', 'valid_to', null),
    'as_correct', jsonb_build_object('valid_from', v_income.valid_from, 'valid_to', v_income.valid_to)));

  if v_prev_clock is null then
    delete from private.clock where singleton;
  else
    update private.clock set frozen_at = v_prev_clock where singleton;
  end if;
  perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);
end $$;
revoke all on function private.seed_demo_arrivals(uuid) from public, anon, authenticated, service_role;

-- SECURITY DEFINER for the reasons given in demo_seed_core; the only change is the line that adds the arrivals.
create or replace function public.reset_demo() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_paths text[];
  v_seed jsonb;
begin
  if not coalesce((select p.is_demo from public.profiles p where p.user_id = v_uid), false) then
    raise exception 'reset is only available for the demo account' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('pios.seed_demo'));
  -- Throttle: one reset per account every 2 minutes (each reset re-seeds ~100 rows).
  if exists (select 1 from public.audit_log a where a.user_id = v_uid and a.action = 'reset_demo'
              and a.created_at > private.now() - interval '2 minutes') then
    raise exception 'the demo was reset moments ago' using errcode = '55P03';
  end if;
  select coalesce(array_agg(s.storage_path order by s.storage_path), '{}') into v_paths
    from public.sources s where s.user_id = v_uid and s.storage_path is not null;

  delete from public.gap_decisions where user_id = v_uid;
  -- Leaves first, so no cascade has to rewrite an append-only row on its way out.
  delete from public.evidence where user_id = v_uid;
  delete from public.conflicts where user_id = v_uid;
  delete from public.council_turns where user_id = v_uid;
  delete from public.council_sessions where user_id = v_uid;
  delete from public.messages where user_id = v_uid;
  delete from public.conversations where user_id = v_uid;
  delete from public.memories where user_id = v_uid;          -- cascades versions and links
  delete from public.proposals where user_id = v_uid;
  delete from public.review_batches where user_id = v_uid;
  delete from public.sources where user_id = v_uid;           -- cascades chunks
  delete from public.dream_runs where user_id = v_uid;
  -- usage_events are kept: they back the hourly and daily AI budgets, so a reset must not refill them.
  -- Reset entries in the audit log are kept too (they back the throttle above).
  delete from public.audit_log where user_id = v_uid and action <> 'reset_demo';

  v_seed := private.seed_demo(v_uid);
  perform private.seed_demo_arrivals(v_uid);
  insert into public.audit_log (user_id, action, target_type, target_id) values (v_uid, 'reset_demo', 'profiles', v_uid);
  return jsonb_build_object('seeded', v_seed, 'storage_paths_to_remove', to_jsonb(v_paths));
end $$;
revoke all on function public.reset_demo() from public, anon, authenticated, service_role;
grant execute on function public.reset_demo() to authenticated;
