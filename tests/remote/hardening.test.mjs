// Remote verification of the security-hardening and demo-reset migrations, through the
// public API with the publishable key, as real signed-in synthetic accounts:
//   A = normal test account, B = demo-flagged eval copy (never the owner's demo account).
// Everything created on A is deleted at the end. B is reset to the seed (that is the feature under test).
// Run: node --env-file=.env.local --test tests/remote/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const password = process.env.PIOS_TEST_PASSWORD;
const emailA = process.env.PIOS_TEST_EMAIL_A;
const emailB = process.env.PIOS_TEST_EMAIL_B;
const ready = Boolean(url && key && password && emailA && emailB);
const resetB = process.env.PIOS_REMOTE_RESET === "1"; // resetting B is opt-in (it wipes eval-copy embeddings)

async function signedIn(email) {
  const c = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign-in failed for test account: ${error.code ?? error.message}`);
  return { c, id: data.user.id };
}

test("remote hardening", { skip: !ready && "test accounts not configured in .env.local" }, async (t) => {
  const A = await signedIn(emailA);
  const B = await signedIn(emailB);

  await t.test("a normal account cannot reset (42501)", async () => {
    const { error } = await A.c.rpc("reset_demo");
    assert.equal(error?.code, "42501");
  });

  await t.test("demo reset works over the API, keeps usage, and is throttled", { skip: !resetB && "set PIOS_REMOTE_RESET=1" }, async () => {
    const { count: usageBefore } = await B.c.from("usage_events").select("id", { count: "exact", head: true });
    const { data, error } = await B.c.rpc("reset_demo");
    if (error?.code === "55P03") return; // reset in the last 2 minutes by an earlier run: the throttle itself is the result
    assert.equal(error, null, `reset failed: ${error?.code}`);
    assert.equal(data.seeded.memories, 35);
    const { count: usageAfter } = await B.c.from("usage_events").select("id", { count: "exact", head: true });
    assert.ok(usageAfter >= usageBefore, "usage records survive a reset");
    const again = await B.c.rpc("reset_demo");
    assert.equal(again.error?.code, "55P03", "a second reset within 2 minutes is refused");
  });

  // ── Creating proposals are redacted when their knowledge is deleted ──────
  const { data: batch, error: bErr } = await A.c.from("review_batches").insert({ user_id: A.id, origin: "inbox", title: "Hardening probe" }).select("id").single();
  assert.equal(bErr, null);
  const payload = (title, content) => ({ kind: "idea", title, content, valid_from: "2026-06-01T00:00:00Z" });
  const { error: pErr } = await A.c.from("proposals").insert([
    { user_id: A.id, batch_id: batch.id, type: "memory", origin: "inbox", rationale: "probe rationale", payload: payload("Probe one", "Synthetic sensitive sentence one.") },
    { user_id: A.id, batch_id: batch.id, type: "memory", origin: "inbox", rationale: "probe rationale", payload: payload("Probe two", "Synthetic sentence two.") },
  ]);
  assert.equal(pErr, null);
  const { error: aErr } = await A.c.rpc("approve_batch", { p_batch_id: batch.id });
  assert.equal(aErr, null);
  const { data: props } = await A.c.from("proposals").select("id, applied, payload").eq("batch_id", batch.id);
  const one = props.find((p) => p.payload?.title === "Probe one");
  const two = props.find((p) => p.payload?.title === "Probe two");
  const m1 = one.applied.memory_id, m2 = two.applied.memory_id;

  try {
    await t.test("link between them, created through an approved proposal", async () => {
      const { data: lb } = await A.c.from("review_batches").insert({ user_id: A.id, origin: "inbox", title: "Hardening links" }).select("id").single();
      const { error } = await A.c.from("proposals").insert({ user_id: A.id, batch_id: lb.id, type: "link", origin: "inbox", rationale: "link rationale",
        payload: { from_memory_id: m1, to_memory_id: m2, relation_type: "relates_to", reason: "Synthetic private reason.", valid_from: "2026-06-01T00:00:00Z" } });
      assert.equal(error, null);
      assert.equal((await A.c.rpc("approve_batch", { p_batch_id: lb.id })).error, null);
    });

    await t.test("deleting a memory redacts its creating proposal and its link's proposal", async () => {
      assert.equal((await A.c.rpc("delete_memory", { p_memory_id: m1 })).error, null);
      const { data: p1 } = await A.c.from("proposals").select("redacted_at, payload, rationale").eq("id", one.id).single();
      assert.ok(p1.redacted_at, "creating proposal redacted");
      assert.ok(!JSON.stringify(p1.payload ?? {}).includes("sensitive"), "payload text gone");
      const { data: lp } = await A.c.from("proposals").select("redacted_at, payload").eq("type", "link").eq("origin", "inbox").order("created_at", { ascending: false }).limit(1).single();
      assert.ok(lp.redacted_at, "link proposal redacted");
      assert.ok(!JSON.stringify(lp.payload ?? {}).includes("private reason"), "link reason gone");
      const { data: p2 } = await A.c.from("proposals").select("redacted_at").eq("id", two.id).single();
      assert.equal(p2.redacted_at, null, "unrelated proposal untouched");
    });

    await t.test("redaction covers the carry lineage", async () => {
      const { error } = await A.c.rpc("record_change", { p_memory_id: m2, p_change_type: "update", p_title: "Probe two", p_content: "Synthetic newer sentence.",
        p_valid_from: "2026-09-15", p_valid_to: null, p_reason: "probe update" });
      assert.equal(error, null);
      const { data: carry } = await A.c.from("memory_versions").select("id").eq("memory_id", m2).eq("change_type", "carry").single();
      assert.equal((await A.c.rpc("redact_version", { p_version_id: carry.id })).error, null);
      const { data: left } = await A.c.from("memory_versions").select("id").eq("memory_id", m2).eq("content", "Synthetic sentence two.");
      assert.equal(left.length, 0, "original and carry both redacted");
      const { data: newer } = await A.c.from("memory_versions").select("content").eq("memory_id", m2).eq("change_type", "update").single();
      assert.equal(newer.content, "Synthetic newer sentence.");
    });

    await t.test("exact usage sum in SQL matches the rows, and is scoped to the caller", async () => {
      const since = "2000-01-01T00:00:00Z";
      const { data: sum, error } = await A.c.rpc("usage_tokens_since", { p_since: since });
      assert.equal(error, null);
      let rows = 0;
      for (let page = 0; ; page++) {
        const { data } = await A.c.from("usage_events").select("tokens_in, tokens_out").order("id").range(page * 1000, page * 1000 + 999);
        rows += data.reduce((n, r) => n + r.tokens_in + r.tokens_out, 0);
        if (data.length < 1000) break;
      }
      assert.equal(Number(sum), rows);
      const { data: anonSum, error: anonErr } = await createClient(url, key, { auth: { persistSession: false } }).rpc("usage_tokens_since", { p_since: since });
      assert.ok(anonErr || Number(anonSum) === 0, "anon gets nothing");
    });

    await t.test("storage bucket refuses types and sizes the app would refuse", async () => {
      const bad = await A.c.storage.from("sources").upload(`${A.id}/probe-${Date.now()}.html`, new Blob(["<script>x</script>"], { type: "text/html" }), { contentType: "text/html" });
      assert.ok(bad.error, "text/html refused");
      const big = await A.c.storage.from("sources").upload(`${A.id}/probe-${Date.now()}.txt`, new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: "text/plain" }), { contentType: "text/plain" });
      assert.ok(big.error, "over 10 MiB refused");
      const { data: listed } = await A.c.storage.from("sources").list(A.id);
      assert.equal((listed ?? []).filter((o) => o.name.startsWith("probe-")).length, 0, "nothing stored");
    });
  } finally {
    const { data: mems } = await A.c.from("memories").select("id");
    for (const m of mems ?? []) await A.c.rpc("delete_memory", { p_memory_id: m.id });
    const { data: bs } = await A.c.from("review_batches").select("id");
    for (const b of bs ?? []) await A.c.from("review_batches").delete().eq("id", b.id);
  }
});
