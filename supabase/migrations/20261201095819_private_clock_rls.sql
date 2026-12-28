-- 0800 · private.clock: RLS with a least-privilege read policy (Supabase linter: rls_disabled).
-- The clock is read by private.now() (SECURITY INVOKER), so signed-in users must be able to read
-- the single row; nobody but the table owner may write it. Writes were already impossible for
-- clients (no INSERT/UPDATE/DELETE/TRUNCATE grants); RLS adds a second, independent barrier.
-- anon keeps no privileges at all. The table owner (migrations, test/demo seeding) is exempt
-- from RLS because it is not FORCEd.

alter table private.clock enable row level security;

revoke all on private.clock from public, anon, authenticated, service_role;
grant select on private.clock to authenticated, service_role;

create policy clock_read on private.clock
  as permissive for select to authenticated, service_role
  using (true);
-- No INSERT / UPDATE / DELETE policies: with RLS enabled, such writes are denied for every
-- client role even if a grant were added by mistake later.
