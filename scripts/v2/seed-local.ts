// Seeds a synthetic persona into the LOCAL Supabase stack (never a remote project): creates a
// password user through the local auth admin API, then replays the fixture through the real RPCs.
// Usage (keys from `supabase status -o env`, kept out of the repo):
//   set -a; . <stack.env>; set +a
//   PIOS_PG_RUN="docker exec -i supabase_db_<project>" node --experimental-strip-types scripts/v2/seed-local.ts <fixture.json> <email> <password-file>
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fixtureBody } from "./fixture-sql.ts";
import type { Fixture } from "../../lib/evolution/replay.ts";

const [file, email, passwordFile] = process.argv.slice(2);
const api = process.env.API_URL ?? "";
const key = process.env.SERVICE_ROLE_KEY ?? "";
if (!file || !email || !passwordFile) throw new Error("usage: seed-local.ts <fixture.json> <email> <password-file>");
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(api)) throw new Error("refusing: API_URL must be the local stack");
if (!key) throw new Error("SERVICE_ROLE_KEY missing (local stack only)");
const password = readFileSync(passwordFile, "utf8").trim();
const fx = JSON.parse(readFileSync(file, "utf8")) as Fixture;

const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
const list = await (await fetch(`${api}/auth/v1/admin/users?per_page=200`, { headers })).json() as { users: { id: string; email: string }[] };
if (list.users.some((u) => u.email === email)) throw new Error(`${email} already exists on the local stack: reset the stack to reseed`);
const res = await fetch(`${api}/auth/v1/admin/users`, { method: "POST", headers, body: JSON.stringify({ email, password, email_confirm: true }) });
if (!res.ok) throw new Error(`create user: ${res.status} ${await res.text()}`);
const user = await res.json() as { id: string };

const run = (process.env.PIOS_PG_RUN ?? "").split(" ").filter(Boolean);
if (!run.length) throw new Error("PIOS_PG_RUN missing");
execFileSync(run[0], [...run.slice(1), "psql", "-U", "supabase_admin", "-d", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
  input: `begin;\n${fixtureBody(fx, user.id)}\ncommit;\n`, encoding: "utf8", stdio: ["pipe", "inherit", "inherit"],
});
console.log(`ok   seeded ${fx.ops.length} ops for ${email}`);
