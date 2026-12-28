-- Knowledge Blind Spots («ما لم أعرفه بعد»).
-- Additive: one table and two functions extended. The questions themselves are computed in code at
-- read time (lib/gaps); this table holds only what code cannot recompute: what the owner decided
-- about a question (answered, put off, ignored, not important, wrong premise).
create table public.gap_decisions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- type:item:slot, ids and dates only, so it survives redaction of the text.
  fingerprint text not null check (char_length(fingerprint) between 3 and 200),
  gap_type text not null check (gap_type in ('deadline_passed', 'ended', 'open_decision', 'asked', 'upstream_changed',
    'uncertain', 'no_basis', 'stale', 'missing_link', 'unserved_goal', 'no_goal')),
  memory_id uuid,
  version_id uuid,
  message_id uuid,
  session_id uuid,
  status text not null check (status in ('answered', 'snoozed', 'dismissed', 'not_important', 'premise_rejected')),
  question text check (char_length(question) <= 1000),
  basis jsonb not null default '[]'::jsonb check (jsonb_typeof(basis) = 'array'),
  snooze_until timestamptz,
  snooze_count integer not null default 0,
  source_id uuid,
  batch_id uuid,
  decided_at timestamptz not null default private.now(),
  unique (id, user_id),
  unique (user_id, fingerprint),
  check ((status = 'snoozed') = (snooze_until is not null)),
  -- Deleting the item, the conversation or the council session deletes the decision about it.
  foreign key (memory_id, user_id) references public.memories (id, user_id) on delete cascade,
  foreign key (version_id, user_id) references public.memory_versions (id, user_id) on delete cascade,
  foreign key (message_id, user_id) references public.messages (id, user_id) on delete cascade,
  foreign key (session_id, user_id) references public.council_sessions (id, user_id) on delete cascade,
  foreign key (source_id, user_id) references public.sources (id, user_id) on delete set null (source_id),
  foreign key (batch_id, user_id) references public.review_batches (id, user_id) on delete set null (batch_id)
);
create index gap_decisions_memory on public.gap_decisions (memory_id);
create index gap_decisions_message on public.gap_decisions (message_id);
create index gap_decisions_session on public.gap_decisions (session_id);
create index gap_decisions_basis on public.gap_decisions using gin (basis jsonb_path_ops);

-- The database keeps the clock and counts how often a question was put off.
create function private.guard_gap_decisions() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.decided_at := private.now();
    new.snooze_count := case when new.status = 'snoozed' then 1 else 0 end;
    return new;
  end if;
  if (new.id, new.user_id, new.fingerprint, new.gap_type) is distinct from (old.id, old.user_id, old.fingerprint, old.gap_type) then
    raise exception 'the question of a decision cannot change' using errcode = '42501';
  end if;
  new.decided_at := old.decided_at;
  new.snooze_count := old.snooze_count;
  if new.status is distinct from old.status or new.snooze_until is distinct from old.snooze_until then
    new.decided_at := private.now();
    if new.status = 'snoozed' then new.snooze_count := old.snooze_count + 1; end if;
  end if;
  return new;
end $$;
create trigger guard before insert or update on public.gap_decisions
  for each row execute function private.guard_gap_decisions();
revoke all on function private.guard_gap_decisions() from public, anon, authenticated;

alter table public.gap_decisions enable row level security;
create policy owner_select on public.gap_decisions for select to authenticated using (user_id = (select auth.uid()));
create policy owner_insert on public.gap_decisions for insert to authenticated with check (user_id = (select auth.uid()));
create policy owner_update on public.gap_decisions for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy owner_delete on public.gap_decisions for delete to authenticated using (user_id = (select auth.uid()));
grant select, delete on public.gap_decisions to authenticated;
grant insert (user_id, fingerprint, gap_type, memory_id, version_id, message_id, session_id, status, question, basis, snooze_until, source_id, batch_id)
  on public.gap_decisions to authenticated;
grant update (status, version_id, question, basis, snooze_until, source_id, batch_id) on public.gap_decisions to authenticated;

-- ── Deletion covers the words of a decided question (same body as v2_evolution, plus the last statement) ──
create or replace function private.redact_dependents(p_owner uuid, p_version_id uuid, p_chunk_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_ref jsonb := jsonb_build_array(jsonb_build_object('id', coalesce(p_version_id, p_chunk_id)));
begin
  update public.messages m set redacted_at = private.now()
  where m.user_id = p_owner and m.redacted_at is null and (
    m.id in (select e.subject_message_id from public.evidence e
             where e.user_id = p_owner and e.subject_message_id is not null
               and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id))
    or m.retrieval @> v_ref);

  update public.council_turns t set content = '{"redacted": true}'::jsonb
  where t.user_id = p_owner and t.content <> '{"redacted": true}'::jsonb and (
    t.id in (select e.subject_turn_id from public.evidence e
             where e.user_id = p_owner and e.subject_turn_id is not null
               and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id))
    or t.session_id in (select s.id from public.council_sessions s
                        where s.user_id = p_owner and s.evidence_snapshot @> v_ref));

  update public.proposals x set redacted_at = private.now()
  where x.user_id = p_owner and x.redacted_at is null
    and (x.id in (select e.subject_proposal_id from public.evidence e
                  where e.user_id = p_owner and e.subject_proposal_id is not null
                    and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id))
         or (p_version_id is not null and x.applied is not null and x.applied ->> 'version_id' = p_version_id::text));

  update public.evidence e set quote = null
  where e.user_id = p_owner and e.quote is not null
    and (e.cited_version_id = p_version_id or e.cited_chunk_id = p_chunk_id);

  if p_version_id is not null then
    update public.conflicts c set explanation = null
    where c.user_id = p_owner and c.explanation is not null
      and (c.version_a = p_version_id or c.version_b = p_version_id);

    delete from public.evolution_narratives n
    where n.user_id = p_owner and n.cites @> v_ref;
  end if;

  -- A decided question keeps its ids (so it is never asked again) and loses its words.
  update public.gap_decisions g set question = null, basis = '[]'::jsonb
  where g.user_id = p_owner and g.question is not null and (
    g.basis @> v_ref
    or g.message_id in (select m.id from public.messages m where m.user_id = p_owner and m.redacted_at is not null)
    or g.session_id in (select t.session_id from public.council_turns t
                        where t.user_id = p_owner and t.content = '{"redacted": true}'::jsonb));
end $$;
revoke all on function private.redact_dependents(uuid, uuid, uuid) from public, anon, authenticated;

-- ── The demo reset clears decisions too (same body, plus one line) ──────────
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
  insert into public.audit_log (user_id, action, target_type, target_id) values (v_uid, 'reset_demo', 'profiles', v_uid);
  return jsonb_build_object('seeded', v_seed, 'storage_paths_to_remove', to_jsonb(v_paths));
end $$;
revoke all on function public.reset_demo() from public, anon, authenticated, service_role;
grant execute on function public.reset_demo() to authenticated;

comment on table public.gap_decisions is 'What the owner decided about a blind-spot question. Open questions are computed, never stored.';
