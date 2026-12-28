// Free Mode: paid AI is off unless the owner opts in per deployment; no paid request can leave
// the server in Free Mode, even when a key is present and a caller skips the configured() check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { aiMode, aiUsers, paidAiAllowed } from "../../lib/ai/mode.ts";

test("free is the default; only PIOS_AI_MODE=openai with a key allows paid calls", () => {
  assert.equal(aiMode({}), "free");
  assert.equal(aiMode({ PIOS_AI_MODE: "OPENAI" }), "free", "exact value only");
  assert.equal(aiMode({ PIOS_AI_MODE: "free" }), "free");
  assert.equal(aiMode({ PIOS_AI_MODE: "openai" }), "openai");
  assert.equal(paidAiAllowed({ OPENAI_API_KEY: "k" }), false, "a key alone does not enable paid AI");
  assert.equal(paidAiAllowed({ PIOS_AI_MODE: "openai" }), false, "opt-in without a key is still off");
  assert.equal(paidAiAllowed({ PIOS_AI_MODE: "openai", OPENAI_API_KEY: "k" }), true);
});

// Limits are per account, so a public Production spends only for listed accounts.
test("Production spends only for accounts in PIOS_AI_USERS and fails closed without the list", () => {
  const owner = "aaaaaaaa-0000-4000-8000-000000000001";
  const other = "11111111-2222-4333-8444-555555555555";
  const on = { PIOS_AI_MODE: "openai", OPENAI_API_KEY: "k" };
  const prod = { ...on, VERCEL_ENV: "production" };
  assert.equal(paidAiAllowed(prod), false, "production without a list is closed");
  assert.equal(paidAiAllowed(prod, owner), false);
  const listed = { ...prod, PIOS_AI_USERS: ` ${owner.toUpperCase()} , not-an-id` };
  assert.deepEqual([...aiUsers(listed)], [owner], "ids are trimmed, lower-cased, malformed entries dropped");
  assert.equal(paidAiAllowed(listed, owner), true);
  assert.equal(paidAiAllowed(listed, other), false, "an account not on the list never spends");
  assert.equal(paidAiAllowed({ ...listed, PIOS_AI_MODE: "free" }, owner), false, "the list never overrides Free Mode");
  assert.equal(paidAiAllowed({ ...on, VERCEL_ENV: "preview" }, other), true, "preview keeps the earlier behaviour");
  assert.equal(paidAiAllowed({ ...on, PIOS_AI_USERS: owner }, other), false, "a list applies wherever it is set");
});

// The AI modules import with extensionless paths (Next.js resolution), so they are checked statically
// here: in each, the Free Mode guard throws before the request is built, and the configured()
// helpers every caller uses defer to the same guard.
test("in both paid modules the Free Mode guard comes before the network request", () => {
  for (const f of ["lib/ai/llm.ts", "lib/ai/embeddings.ts"]) {
    const src = readFileSync(f, "utf8");
    const guard = src.search(/!paidAiAllowed\(process\.env, (call\.)?userId\)/);
    const request = src.indexOf("await fetch(");
    assert.ok(guard > 0 && request > guard, `${f}: guard before fetch`);
    assert.match(src, /Configured\(userId\?: string\) \{[^}]*return paidAiAllowed\(process\.env, userId\);/, `${f}: configured() defers to the mode`);
  }
});

test("only lib/ai/llm.ts and lib/ai/embeddings.ts talk to a paid provider, and both check the mode", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(n)) files.push(p);
    }
  };
  for (const d of ["lib", "app", "components"]) walk(d);
  const callers = files.filter((f) => readFileSync(f, "utf8").includes("api.openai.com"));
  assert.deepEqual(callers.sort(), ["lib/ai/embeddings.ts", "lib/ai/llm.ts"]);
  for (const f of callers) assert.match(readFileSync(f, "utf8"), /paidAiAllowed\(process\.env, (call\.)?userId\)/, `${f} checks the mode for the calling account`);
});
