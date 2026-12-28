-- 1500 · Conflict kinds.
-- A `contradicts` conflict now says what kind of conflict it is, so the product can tell a real
-- contradiction from a practical one:
--   logical       two statements about the same subject cannot both be true;
--   temporal      two commitments or plans collide in time;
--   decision      a decision or rule rules out a plan, request or commitment;
--   goal_tension  a choice works against a stated goal without making it impossible.
-- Only `logical` is presented as a contradiction; the other three are shown as possible conflicts.
-- Rows written before this migration keep kind = null (shown as an unclassified conflict).
-- The kind is part of the conflict's identity: guard_conflicts already rejects any UPDATE outside
-- status/resolution/resolved_at/explanation, so it cannot be changed after insertion.

create type public.conflict_kind as enum ('logical', 'temporal', 'decision', 'goal_tension');

alter table public.conflicts add column kind public.conflict_kind;
alter table public.conflicts add constraint conflicts_kind_only_contradicts check (kind is null or relation = 'contradicts');

-- Same column-level insert grant as the other identity columns (rls_grants).
grant insert (kind) on public.conflicts to authenticated;

-- flag_conflict gains an optional kind (last, defaulted: existing named-argument callers such as
-- the demo seed keep working). Same body otherwise; still SECURITY INVOKER, so RLS and the
-- same-owner composite FKs decide what may be flagged.
drop function public.flag_conflict(uuid, uuid, public.conflict_relation, text, text);
create function public.flag_conflict(
  p_version_a uuid, p_version_b uuid, p_relation public.conflict_relation, p_explanation text,
  p_detected_by text default 'user', p_kind public.conflict_kind default null
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_id uuid;
begin
  if p_version_a = p_version_b then raise exception 'a version cannot conflict with itself' using errcode = '22023'; end if;
  if p_kind is not null and p_relation <> 'contradicts' then
    raise exception 'only a contradicts conflict has a kind' using errcode = '22023';
  end if;
  insert into public.conflicts (user_id, version_a, version_b, relation, explanation, detected_by, kind)
    values (v_uid, least(p_version_a, p_version_b), greatest(p_version_a, p_version_b), p_relation, p_explanation, p_detected_by, p_kind)
    on conflict (version_a, version_b) do nothing
    returning id into v_id;
  if v_id is null then
    select c.id into v_id from public.conflicts c
      where c.version_a = least(p_version_a, p_version_b) and c.version_b = greatest(p_version_a, p_version_b);
  end if;
  return v_id;
end $$;
revoke all on function public.flag_conflict(uuid, uuid, public.conflict_relation, text, text, public.conflict_kind) from public, anon, authenticated;
grant execute on function public.flag_conflict(uuid, uuid, public.conflict_relation, text, text, public.conflict_kind) to authenticated, service_role;
