-- 0500 · Knowledge proposals: the only path by which AI-originated claims become authoritative.
--
-- SECURITY DEFINER — justification: clients hold no UPDATE privilege on public.proposals, so a
-- proposal's status can never be flipped to "approved" without its payload actually being applied
-- by this code. These functions (1) require an authenticated user, (2) act only on that user's
-- proposals (explicit user_id = auth.uid() predicate — RLS is bypassed here), (3) apply through the
-- same invoker functions users call directly, which re-check ownership, and (4) rely on composite
-- (id, user_id) foreign keys so no payload can reference another user's rows.
-- Idempotent: approving an approved proposal returns the original result and writes nothing.
-- Concurrency: the proposal row is locked FOR UPDATE, so duplicate approvals serialize.

create function private.apply_proposal(p public.proposals, v_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_id uuid;
  v_applied jsonb;
  v_source uuid := coalesce((v_payload ->> 'source_id')::uuid, p.source_id);
  v_from timestamptz := (v_payload ->> 'valid_from')::timestamptz;
  v_to timestamptz := (v_payload ->> 'valid_to')::timestamptz;
begin
  case p.type
    when 'memory', 'decision' then
      select * into r from public.create_memory(
        p_kind := coalesce((v_payload ->> 'kind')::public.memory_kind, case when p.type = 'decision' then 'decision'::public.memory_kind end),
        p_title := v_payload ->> 'title',
        p_content := v_payload ->> 'content',
        p_valid_from := v_from,
        p_valid_to := v_to,
        p_epistemic := coalesce((v_payload ->> 'epistemic_status')::public.epistemic_status,
                                case when p.type = 'decision' then 'decision'::public.epistemic_status else 'fact' end),
        p_reason := v_payload ->> 'reason',
        p_source_id := v_source,
        p_origin := p.origin,
        p_proposal_id := p.id);
      if r.memory_id is null then raise exception 'proposal payload missing kind' using errcode = '22023'; end if;
      v_applied := jsonb_build_object('memory_id', r.memory_id, 'version_id', r.version_id);
      v_id := r.version_id;
    when 'version', 'retraction' then
      v_id := public.record_change(
        p_memory_id := (v_payload ->> 'memory_id')::uuid,
        p_change_type := case when p.type = 'retraction' then 'retract'::public.change_type
                              else coalesce((v_payload ->> 'change_type')::public.change_type, 'update') end,
        p_title := v_payload ->> 'title',
        p_content := v_payload ->> 'content',
        p_valid_from := v_from,
        p_valid_to := v_to,
        p_reason := v_payload ->> 'reason',
        p_source_id := v_source,
        p_epistemic := (v_payload ->> 'epistemic_status')::public.epistemic_status,
        p_expected_version := (v_payload ->> 'expected_version')::integer,
        p_origin := p.origin,
        p_proposal_id := p.id);
      v_applied := jsonb_build_object('memory_id', v_payload ->> 'memory_id', 'version_id', v_id);
    when 'link' then
      v_id := public.create_link(
        p_from := (v_payload ->> 'from_memory_id')::uuid,
        p_to := (v_payload ->> 'to_memory_id')::uuid,
        p_relation := (v_payload ->> 'relation_type')::public.relation_type,
        p_reason := v_payload ->> 'reason',
        p_classification := coalesce((v_payload ->> 'classification')::public.link_classification, 'inferred'),
        p_valid_from := v_from,
        p_valid_to := v_to,
        p_origin := p.origin,
        p_proposal_id := p.id);
      v_applied := jsonb_build_object('link_id', v_id);
    when 'merge' then
      perform public.merge_memories(
        p_keep := (v_payload ->> 'keep_memory_id')::uuid,
        p_merge := (v_payload ->> 'merge_memory_id')::uuid,
        p_reason := v_payload ->> 'reason',
        p_origin := p.origin,
        p_proposal_id := p.id);
      v_applied := jsonb_build_object('memory_id', v_payload ->> 'keep_memory_id', 'merged_memory_id', v_payload ->> 'merge_memory_id');
    when 'conflict_resolution' then
      perform public.resolve_conflict(
        (v_payload ->> 'conflict_id')::uuid,
        (v_payload ->> 'status')::public.conflict_status,
        v_payload ->> 'resolution');
      v_applied := jsonb_build_object('conflict_id', v_payload ->> 'conflict_id');
  end case;

  -- Provenance: the proposal's evidence becomes evidence of the knowledge it created.
  if p.type in ('memory', 'decision', 'version') then
    insert into public.evidence (user_id, subject_version_id, cited_chunk_id, cited_version_id, quote, stance)
      select e.user_id, v_id, e.cited_chunk_id, e.cited_version_id, e.quote, e.stance
      from public.evidence e where e.subject_proposal_id = p.id and e.sys_to is null;
  elsif p.type = 'link' then
    insert into public.evidence (user_id, subject_link_id, cited_chunk_id, cited_version_id, quote, stance)
      select e.user_id, v_id, e.cited_chunk_id, e.cited_version_id, e.quote, e.stance
      from public.evidence e where e.subject_proposal_id = p.id and e.sys_to is null;
  end if;
  return v_applied;
end $$;

create function public.approve_proposal(p_proposal_id uuid, p_edited_payload jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  p public.proposals%rowtype;
  v_applied jsonb;
begin
  select * into p from public.proposals x where x.id = p_proposal_id and x.user_id = v_uid for update;
  if not found then raise exception 'proposal not found' using errcode = 'P0002'; end if;
  if p.status = 'approved' then return p.applied; end if;  -- idempotent
  if p.status = 'rejected' then raise exception 'proposal was already rejected' using errcode = '55000'; end if;
  if p.redacted_at is not null then raise exception 'proposal content was deleted' using errcode = '55000'; end if;
  if p_edited_payload is not null and jsonb_typeof(p_edited_payload) <> 'object' then
    raise exception 'edited payload must be a JSON object' using errcode = '22023';
  end if;
  v_applied := private.apply_proposal(p, coalesce(p_edited_payload, p.payload));
  update public.proposals set status = 'approved', applied = v_applied, edited_payload = p_edited_payload
    where id = p.id;
  return v_applied;
end $$;

create function public.reject_proposal(p_proposal_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_status public.proposal_status;
begin
  select x.status into v_status from public.proposals x where x.id = p_proposal_id and x.user_id = v_uid for update;
  if not found then raise exception 'proposal not found' using errcode = 'P0002'; end if;
  if v_status = 'rejected' then return; end if;  -- idempotent
  if v_status = 'approved' then raise exception 'proposal was already approved' using errcode = '55000'; end if;
  update public.proposals set status = 'rejected' where id = p_proposal_id;
end $$;

-- One review action per batch. All-or-nothing: any failure rolls back the whole batch.
create function public.approve_batch(p_batch_id uuid, p_only uuid[] default null)
returns table (proposal_id uuid, applied jsonb)
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_id uuid;
begin
  perform 1 from public.review_batches b where b.id = p_batch_id and b.user_id = v_uid;
  if not found then raise exception 'batch not found' using errcode = 'P0002'; end if;
  for v_id in
    select x.id from public.proposals x
    where x.batch_id = p_batch_id and x.user_id = v_uid and x.status = 'pending'
      and (p_only is null or x.id = any (p_only))
    order by x.created_at, x.id
  loop
    proposal_id := v_id;
    applied := public.approve_proposal(v_id);
    return next;
  end loop;
end $$;

create function public.reject_batch(p_batch_id uuid, p_only uuid[] default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_id uuid;
  n integer := 0;
begin
  perform 1 from public.review_batches b where b.id = p_batch_id and b.user_id = v_uid;
  if not found then raise exception 'batch not found' using errcode = 'P0002'; end if;
  for v_id in
    select x.id from public.proposals x
    where x.batch_id = p_batch_id and x.user_id = v_uid and x.status = 'pending'
      and (p_only is null or x.id = any (p_only))
  loop
    perform public.reject_proposal(v_id);
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function private.apply_proposal(public.proposals, jsonb) from public, anon, authenticated;
