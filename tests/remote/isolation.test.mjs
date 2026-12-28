// Remote isolation test (exit check: "two test users isolated").
// Runs against the real Supabase project through the public API with the publishable key and
// two synthetic, confirmed test accounts. Every row it creates is deleted at the end.
// Run: node --env-file=.env.local --test tests/remote/
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const password = process.env.PIOS_TEST_PASSWORD;
const emails = [process.env.PIOS_TEST_EMAIL_A, process.env.PIOS_TEST_EMAIL_B];
const ready = Boolean(url && key && password && emails[0] && emails[1]);

const client = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const created = [];
let A, B, anon;

async function signedIn(email) {
  const c = client();
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign-in failed for test account: ${error.code ?? error.message}`);
  return { c, id: data.user.id };
}

test("remote isolation", { skip: !ready && "test accounts not configured in .env.local" }, async (t) => {
  A = await signedIn(emails[0]);
  B = await signedIn(emails[1]);
  anon = client();
  assert.notEqual(A.id, B.id);

  await t.test("profile row was created by the auth trigger", async () => {
    const { data, error } = await A.c.from("profiles").select("user_id, locale").eq("user_id", A.id).single();
    assert.equal(error, null);
    assert.equal(data.user_id, A.id);
  });

  const { data: mem, error: memErr } = await A.c.rpc("create_memory", {
    p_kind: "idea", p_title: "Isolation probe", p_content: "Synthetic test content — safe to delete", p_reason: "remote isolation test",
  });
  assert.equal(memErr, null);
  const memoryId = mem[0].memory_id;
  created.push(memoryId);

  await t.test("owner sees own memory and version", async () => {
    const { data } = await A.c.from("memory_versions").select("id").eq("memory_id", memoryId);
    assert.equal(data.length, 1);
  });

  await t.test("other user cannot read it (tables and RPCs)", async () => {
    for (const table of ["memories", "memory_versions", "audit_log"]) {
      const { data, error } = await B.c.from(table).select("*").eq(table === "memories" ? "id" : table === "audit_log" ? "target_id" : "memory_id", memoryId);
      assert.equal(error, null);
      assert.equal(data.length, 0, `${table} leaked`);
    }
    const { data: k } = await B.c.rpc("knowledge_at", {});
    assert.equal(k.filter((r) => r.memory_id === memoryId).length, 0);
    const { data: h } = await B.c.rpc("memory_history", { p_memory_id: memoryId });
    assert.equal(h.length, 0);
    const { data: s } = await B.c.rpc("search_knowledge", { p_query: "Isolation probe" });
    assert.equal(s.length, 0);
  });

  await t.test("other user cannot change or delete it", async () => {
    const { error } = await B.c.rpc("record_change", {
      p_memory_id: memoryId, p_change_type: "update", p_title: "x", p_content: "y", p_valid_from: new Date().toISOString(), p_reason: "attack",
    });
    assert.ok(error, "record_change by another user must fail");
    const { data: deleted } = await B.c.rpc("delete_memory", { p_memory_id: memoryId });
    assert.equal(deleted, false);
    const { data: still } = await A.c.from("memories").select("id").eq("id", memoryId);
    assert.equal(still.length, 1);
  });

  await t.test("other user cannot attach rows to it (composite FK)", async () => {
    const { error } = await B.c.from("memory_versions").insert({
      memory_id: memoryId, title: "x", content: "y", change_type: "create", valid_from: new Date().toISOString(),
    });
    assert.ok(error);
  });

  await t.test("anon gets nothing", async () => {
    const { data, error } = await anon.from("memories").select("id");
    assert.ok(error || data.length === 0);
    const { error: rpcErr } = await anon.rpc("knowledge_at", {});
    assert.ok(rpcErr, "anon must not execute RPCs");
  });

  await t.test("demo accounts are isolated: a normal user sees none of their data and cannot reset/seed", async () => {
    // Account A is a normal user; demo-flagged accounts (the owner's demo and the synthetic eval copy) hold data.
    for (const table of ["memories", "memory_versions", "sources", "conflicts", "proposals", "council_sessions", "dream_runs"]) {
      const { data, error } = await A.c.from(table).select("user_id").neq("user_id", A.id).limit(1);
      assert.equal(error, null);
      assert.equal(data.length, 0, `${table}: rows of another account are visible`);
    }
    const { error: resetErr } = await A.c.rpc("reset_demo");
    assert.equal(resetErr?.code, "42501", "a normal account cannot reset (it is not a demo account)");
    const { error: seedErr } = await A.c.rpc("seed_demo", { p_user: A.id });
    assert.ok(seedErr, "seed_demo is not callable by clients");
    const { error: anonReset } = await anon.rpc("reset_demo");
    assert.ok(anonReset, "anon cannot call reset_demo");
    const { error: flagErr } = await A.c.from("profiles").update({ is_demo: true }).eq("user_id", A.id);
    const { data: prof } = await A.c.from("profiles").select("is_demo").eq("user_id", A.id).single();
    assert.ok(flagErr || prof.is_demo === false, "a user cannot flag their own account as demo");
  });

  await t.test("client cannot forge system time or audit rows", async () => {
    const { error } = await A.c.from("audit_log").insert({ user_id: A.id, action: "x", target_type: "x" });
    assert.ok(error);
  });
});

after(async () => {
  for (const id of created) {
    const { data, error } = await A.c.rpc("delete_memory", { p_memory_id: id });
    if (error || data !== true) console.error("cleanup failed for a probe memory");
  }
  await A?.c.auth.signOut();
  await B?.c.auth.signOut();
});
