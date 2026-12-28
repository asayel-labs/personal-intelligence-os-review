import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// Supabase loads the safeupdate guard on API connections: an UPDATE or DELETE without WHERE fails
// with "DELETE requires a WHERE clause" (SQLSTATE 21000) when reached through PostgREST — local
// PostgreSQL does not have the guard, so this static check is the safety net.
// Functions superseded by a later "create or replace" are listed with the migration that fixes them.
const SUPERSEDED: Record<string, string> = {
  "20261201112509_demo_seed.sql": "20261202063709_demo_seed_core.sql (seed_demo restores the clock with WHERE singleton)",
};

test("no UPDATE/DELETE without a WHERE clause in any applied function body", () => {
  const dir = "supabase/migrations";
  const offenders: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql"))) {
    if (SUPERSEDED[f]) continue;
    const sql = readFileSync(`${dir}/${f}`, "utf8").replace(/--[^\n]*/g, "");
    for (const stmt of sql.split(";")) {
      const s = stmt.replace(/\s+/g, " ").trim().toLowerCase();
      const isDml = /^(.*\b(then|else|begin|loop)\s+)?(delete from|update)\s+[a-z_."]+/.test(s) && !/^(create|alter|grant|revoke|insert)/.test(s);
      if (!isDml) continue;
      const tail = s.replace(/^.*?\b(delete from|update)\b/, "$1");
      if (/^(delete from|update)\b/.test(tail) && !/\bwhere\b/.test(tail) && !/on conflict/.test(tail)) offenders.push(`${f}: ${tail.slice(0, 80)}`);
    }
  }
  assert.deepEqual(offenders, []);
});
