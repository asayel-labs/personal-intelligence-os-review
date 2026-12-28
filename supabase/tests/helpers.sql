-- Test helpers (loaded after migrations, before test files). Never deployed.
create schema if not exists tests;
grant usage on schema tests to anon, authenticated, service_role;
grant usage on schema extensions to anon, authenticated, service_role;

-- Deterministic user ids from names.
create or replace function tests.uid(p_name text) returns uuid language sql immutable as $$
  select md5('pios-test-' || p_name)::uuid
$$;

create or replace function tests.create_user(p_name text) returns uuid language sql as $$
  insert into auth.users (id, email) values (tests.uid(p_name), p_name || '@example.test')
  on conflict (id) do update set email = excluded.email
  returning id
$$;

-- Act as an authenticated user / anon for the rest of the transaction (call while superuser).
create or replace function tests.as_user(p_name text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', tests.uid(p_name), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create or replace function tests.as_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('role', 'anon', true);
end $$;

-- Freeze / unfreeze system time (superuser only).
create or replace function tests.clock(p_at timestamptz) returns void language sql as $$
  insert into private.clock (singleton, frozen_at) values (true, p_at)
  on conflict (singleton) do update set frozen_at = excluded.frozen_at
$$;
create or replace function tests.unfreeze() returns void language sql as $$
  delete from private.clock
$$;

-- pgTAP keeps state in session temp tables owned by the superuser; let the switched roles write them.
create or replace function tests.share_tap() returns void language plpgsql as $$
declare r record;
begin
  for r in select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.oid = pg_my_temp_schema() and c.relkind in ('r', 'S') loop
    execute format('grant all on %I to public', r.relname);
  end loop;
  execute 'grant usage on schema ' || pg_my_temp_schema()::regnamespace || ' to public';
end $$;

-- One-hot vector for deterministic semantic-search fixtures.
create or replace function tests.onehot(p_pos integer) returns extensions.vector language sql immutable as $$
  select (array_fill(0::real, array[p_pos - 1]) || array[1::real] || array_fill(0::real, array[1536 - p_pos]))::extensions.vector
$$;

grant execute on all functions in schema tests to anon, authenticated, service_role;

-- Server context with no end user (service role, no JWT subject).
create or replace function tests.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
end $$;
grant execute on function tests.as_service() to service_role;
