// Fixture → SQL that replays it through the real RPCs (create_memory, record_change, create_link,
// flag_conflict) as one user, with the record clock frozen at each op's `at`. Plain SQL (no test
// helpers), run as a database superuser on a LOCAL database only. Used by replay-check.ts (rolled
// back) and seed-local.ts (committed, synthetic accounts on the local stack).
import type { Fixture } from "../../lib/evolution/replay.ts";

const lit = (s: string | null | undefined) => (s == null ? "null" : `'${String(s).replace(/'/g, "''")}'`);

export function fixtureBody(fx: Fixture, userId: string): string {
  const as = `perform set_config('request.jwt.claims', json_build_object('sub', ${lit(userId)}, 'role', 'authenticated')::text, true); perform set_config('role', 'authenticated', true);`;
  const su = `perform set_config('role', current_setting('pios.su'), true);`;
  const body: string[] = [];
  for (const op of fx.ops) {
    body.push(`  ${su} insert into private.clock (singleton, frozen_at) values (true, ${lit(op.at)}) on conflict (singleton) do update set frozen_at = excluded.frozen_at; ${as}`);
    if (op.op === "memory") {
      body.push(`  select memory_id into v from public.create_memory(${lit(op.kind)}::public.memory_kind, ${lit(op.title)}, ${lit(op.content)}, ${lit(op.valid_from)}, ${lit(op.valid_to)});`,
        `  ids := ids || jsonb_build_object(${lit(op.key)}, v);`);
    } else if (op.op === "change") {
      body.push(`  perform public.record_change((ids ->> ${lit(op.memory)})::uuid, ${lit(op.type)}::public.change_type, ${lit(op.title)}, ${lit(op.content)}, ${lit(op.valid_from)}, ${lit(op.valid_to)}, ${lit(op.reason ?? "fixture")});`);
    } else if (op.op === "link") {
      body.push(`  perform public.create_link((ids ->> ${lit(op.from)})::uuid, (ids ->> ${lit(op.to)})::uuid, ${lit(op.relation)}::public.relation_type, ${lit(op.reason)}, 'user', ${lit(op.valid_from)}, ${lit(op.valid_to)});`);
    } else {
      const cur = (k: string) => `(select x.id from public.memory_versions x where x.memory_id = (ids ->> ${lit(k)})::uuid and x.sys_to is null and not x.retracted order by x.valid_from desc limit 1)`;
      body.push(`  perform public.flag_conflict(${cur(op.a)}, ${cur(op.b)}, 'contradicts', ${lit(op.explanation)}, 'user');`);
    }
  }
  return `do $fixture$
declare ids jsonb := '{}'; v uuid;
begin
  perform set_config('pios.su', current_user, true);
${body.join("\n")}
  perform set_config('role', current_setting('pios.su'), true);
  delete from private.clock;
  create temp table if not exists fixture_ids (ids jsonb);
  insert into fixture_ids values (ids);
end $fixture$;`;
}
