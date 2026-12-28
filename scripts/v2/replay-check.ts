// Fidelity check: the pure replay (lib/evolution/replay.ts) must produce exactly the versions the
// real RPCs write. Replays an evaluation fixture through create_memory / record_change / create_link on a
// LOCAL test database (frozen clock, synthetic user, one transaction, rolled back), reads the versions back
// and compares them field by field with the pure replay.
// Usage (after scripts/db-test.sh has built the local database):
//   PIOS_PG_RUN="docker exec -i pios-pg17" node --experimental-strip-types scripts/v2/replay-check.ts [fixture.json]
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { replay, type Fixture } from "../../lib/evolution/replay.ts";
import { fixtureBody } from "./fixture-sql.ts";
import { createHash } from "node:crypto";

const file = process.argv[2] ?? "eval/sets/v2/evolution.json";
const fx = JSON.parse(readFileSync(file, "utf8")) as Fixture;
const run = (process.env.PIOS_PG_RUN ?? "sudo -u postgres").split(" ");
const db = process.env.PIOS_TEST_DB ?? "pios_test";
// Same id as tests.uid('replay'): md5('pios-test-replay') read as a uuid.
const h = createHash("md5").update("pios-test-replay").digest("hex");
const uid = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
const sql = `begin;
select tests.create_user('replay');
${fixtureBody(fx, uid)}
select json_agg(json_build_object(
  'key', k.key, 'change_type', v.change_type, 'reason', v.change_reason, 'title', v.title, 'content', v.content, 'retracted', v.retracted,
  'valid_from', v.valid_from, 'valid_to', v.valid_to, 'sys_from', v.sys_from, 'sys_to', v.sys_to,
  'supersedes', (select s.version_no from public.memory_versions s where s.id = v.supersedes_version_id), 'version_no', v.version_no
) order by k.key, v.version_no)
from public.memory_versions v
join (select e.key, e.value #>> '{}' as id from fixture_ids r, jsonb_each(r.ids) e) k on k.id::uuid = v.memory_id;
rollback;`;

const out = execFileSync(run[0], [...run.slice(1), "psql", "-U", "postgres", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", db, "-f", "-"], { input: sql, encoding: "utf8" });
const rows = JSON.parse(out.split("\n").find((l) => l.startsWith("[")) ?? "[]") as Record<string, string | number | boolean | null>[];
const t = (x: unknown) => (x == null ? null : new Date(String(x)).toISOString());
const dbRows = rows.map((r) => [r.key, r.version_no, r.change_type, r.reason ?? null, r.title, r.content, r.retracted, t(r.valid_from), t(r.valid_to), t(r.sys_from), t(r.sys_to), r.supersedes ?? null].join(" | "));

const R = replay(fx);
const noOf = new Map(R.versions.map((v) => [v.id, v.versionNo]));
const pure = [...R.versions]
  .sort((a, b) => a.memoryId.localeCompare(b.memoryId) || a.versionNo - b.versionNo)
  .map((v) => [v.memoryId.slice(2), v.versionNo, v.changeType, v.changeType === "create" || v.changeType === "carry" ? null : (v.reason ?? "fixture"), v.title, v.content, v.retracted, v.validFrom, v.validTo, v.sysFrom, v.sysTo, v.supersedesId ? noOf.get(v.supersedesId) : null].join(" | "));

const missing = pure.filter((p) => !dbRows.includes(p));
const extra = dbRows.filter((d) => !pure.includes(d));
console.log(`versions: database ${dbRows.length}, replay ${pure.length}`);
if (missing.length || extra.length) {
  console.log("only in replay:\n  " + missing.join("\n  "));
  console.log("only in database:\n  " + extra.join("\n  "));
  console.log("FAIL replay differs from the database");
  process.exit(1);
}
console.log("ok   replay is identical to the database's own write semantics (every field, every version)");
