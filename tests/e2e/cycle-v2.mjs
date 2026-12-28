// The whole life of one piece of knowledge, in a real browser: an outside source → a proposal → the owner's
// approval → every room of the app → an outside AI tool → a change at the source → the same item with its history.
// Local stack, simulated GitHub, mock AI. One synthetic account, removed at the end. About a minute.
//   PIOS_MOCK_CAPTURE=<file> node tests/e2e/cycle-v2.mjs <outDir> <stack.env> [base] [sim]
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createClient } from "@supabase/supabase-js";
import { launch, newPage, signIn } from "./cdp.mjs";

const [out, stackFile, base = "http://localhost:3100", sim = "http://127.0.0.1:3199"] = process.argv.slice(2);
const env = Object.fromEntries(readFileSync(stackFile, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.API_URL) || !/^http:\/\/localhost:\d+$/.test(base)) throw new Error("local stack only");
const CAPTURE = process.env.PIOS_MOCK_CAPTURE;
if (!CAPTURE || !existsSync(CAPTURE)) throw new Error("the app must run with the mock AI provider");
mkdirSync(out, { recursive: true });
const report = { at: new Date().toISOString(), against: "local simulator, mock AI", checks: [] };
const check = (name, ok, detail) => { report.checks.push({ name, ok: Boolean(ok), ...(ok ? {} : { detail }) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` — ${JSON.stringify(detail)?.slice(0, 700)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const must = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };
const control = (o) => fetch(`${sim}/__control`, { method: "POST", body: JSON.stringify(o) });
const sent = () => readFileSync(CAPTURE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.url);

const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const stamp = Date.now().toString(36); const password = `Local-${stamp}-x9`; const email = `cycle-${stamp}@pios.local`;
const user = must(await admin.auth.admin.createUser({ email, password, email_confirm: true })).user;
const db = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
await db.auth.signInWithPassword({ email, password });
const goal = must(await db.rpc("create_memory", { p_kind: "goal", p_title: "نشر ورقة الاسترجاع", p_content: "أريد نشر ورقة عن الاسترجاع في مؤتمر.", p_valid_from: "2026-09-01" }))[0];

const answers = [];
const listener = createServer((q, r) => { const u = new URL(q.url, "http://localhost"); if (u.pathname === "/callback") answers.push(u.searchParams); r.end("ok"); });
await new Promise((r) => listener.listen(0, "localhost", r));

const b = await launch();
setTimeout(() => { console.log("FAIL the run took more than 115s"); b.close(); setTimeout(() => process.exit(1), 600); }, 115_000).unref();
try {
  const p = await newPage(b);
  await signIn(p, base, email, password);
  const text = (sel = "main") => p.evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
  const click = (sel, words) => p.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => !e.disabled && e.textContent.trim().includes(${JSON.stringify(words)})); if (!el) return false; el.click(); return true; })()`);
  const until = async (expr, n = 150) => { for (let i = 0; i < n; i++) { if (await (typeof expr === "string" ? p.evaluate(expr).catch(() => false) : expr())) return true; await sleep(100); } return false; };
  const row = "[...document.querySelectorAll('.st-row')].find((r) => r.querySelector('.st-name').textContent.includes('GitHub'))";
  const rowClick = (words) => p.evaluate(`(() => { const el = [...${row}.querySelectorAll('a, button')].find((e) => !e.disabled && e.textContent.includes(${JSON.stringify(words)})); if (!el) return false; el.click(); return true; })()`);
  const conn = async () => must(await db.from("connections").select("*").maybeSingle());
  const lastRun = async () => must(await db.from("sync_runs").select("*").order("started_at", { ascending: false }).limit(1))[0];
  const pending = async () => must(await db.from("proposals").select("id, type, payload").eq("origin", "connector").eq("status", "pending"));
  const read = async () => { const before = (await lastRun())?.id; await p.goto(`${base}/ar/sources`); await rowClick("قراءة الجديد"); await until(async () => { const r = await lastRun(); return r && r.id !== before && r.status !== "running"; }); await p.settle(); return lastRun(); };
  const approve = async () => { await p.goto(`${base}/ar/inbox`); await p.evaluate("(document.querySelector('.arr-all') ?? document.querySelector('.arr-card .btn-solid'))?.click()"); await until(async () => (await pending()).length === 0); await p.settle(); };
  const count = async () => must(await db.from("memories").select("id")).length;
  const item = async (title) => must(await db.from("memory_versions").select("*").ilike("title", `%${title}%`).order("version_no"));

  // ── 1. Source → proposal → approval ──
  await p.goto(`${base}/ar/settings`); await rowClick("ربط"); await until("location.search.includes('stream=')"); await p.settle();
  await until("document.querySelector('dialog.drawer')?.open === true");
  await db.from("connections").update({ ai_access: "allowed" }).eq("id", (await conn()).id); // the owner's choice; its button is covered by streams-v2
  await click(".st-sheet button", "اختيار"); await until("document.querySelectorAll('.st-choices input').length > 0");
  await p.evaluate("[...document.querySelectorAll('.st-choices label')].find((l) => l.textContent.includes('thesis-rag')).querySelector('input').click()");
  await click(".st-choices button", "حفظ الاختيار"); await until(async () => (await lastRun())?.status === "done");
  const first = await pending();
  check("the source became proposals, and nothing else", first.filter((x) => x.type === "memory").length === 3 && (await count()) === 1, first.map((x) => x.type));
  await approve();
  check("approval made each of them one item", (await count()) === 4);
  const kindOf = Object.fromEntries(must(await db.from("memories").select("id, kind")).map((m) => [m.id, m.kind]));
  const project = (await item("thesis-rag")).find((v) => kindOf[v.memory_id] === "project"); const [release] = await item("آخر إصدار"); const [milestone] = await item("Final submission");
  check("they came with an original, and are open to AI as the owner chose", [project, release, milestone].every((v) => v?.source_id && v.origin === "connector") && must(await db.from("memories").select("ai_access").neq("id", goal.memory_id)).every((m) => m.ai_access === "allowed"));

  // ── 2. Reading again adds nothing ──
  const again = await read();
  check("reading again adds nothing", again.status === "done" && (await pending()).length === 0 && (await count()) === 4, again.counts);

  // ── 3. The item in every room ──
  await p.goto(`${base}/ar/memories/${project.memory_id}`);
  check("its page shows the original's words", /Retrieval over Arabic|retrieves passages/.test(await text()), (await text()).slice(0, 400));
  await p.goto(`${base}/ar/brain`);
  check("«العقل الحي» has it", (await p.evaluate("document.querySelector('main').textContent")).includes("thesis-rag"));
  await p.goto(`${base}/ar/questions`);
  check("«ما لم أعرفه بعد» opens and reads it as known", !/تعذّر|خطأ/.test(await text()) && (await text()).length > 50);
  await p.shot(`${out}/questions.png`);
  await p.goto(`${base}/ar`);
  let from = sent().length;
  await p.evaluate("window.dispatchEvent(new CustomEvent('pios:assistant', { detail: { question: 'ماذا يفعل مشروع thesis-rag؟' } }))"); await sleep(500);
  await p.evaluate("[...document.querySelectorAll('form')].find((x) => x.closest('dialog[open]'))?.requestSubmit()");
  await until(async () => sent().slice(from).some((r) => r.body.includes("thesis-rag") && r.url.endsWith("/responses")));
  check("the assistant is given it as evidence", sent().slice(from).some((r) => r.url.endsWith("/responses") && /Retrieval over Arabic|retrieves passages/.test(r.body)), sent().slice(from).map((r) => r.url));

  await p.goto(`${base}/ar/council`); from = sent().length;
  await p.evaluate(`(() => { const q = document.querySelector('#council-q'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(q, 'هل أواصل العمل على thesis-rag قبل نشر الورقة؟'); q.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('input[name=mode][value=light]').click(); document.querySelector('.council-ask button[type=submit]').click(); })()`);
  await until(async () => ["awaiting_decision", "decided", "aborted"].includes(must(await db.from("council_sessions").select("status").limit(1))[0]?.status), 300);
  const session = must(await db.from("council_sessions").select("status, evidence_snapshot").limit(1))[0];
  check("the Council weighed it as evidence", session?.status === "awaiting_decision" && JSON.stringify(session.evidence_snapshot).includes(project.id), { s: session?.status, n: session?.evidence_snapshot?.length });

  await p.goto(`${base}/ar/dream`); from = sent().length; const versions = must(await db.from("memory_versions").select("id")).length;
  await p.evaluate("document.querySelector('.dream-start button[type=submit]')?.click()");
  await until(async () => { const r = must(await db.from("dream_runs").select("status").limit(1))[0]; return r && r.status !== "running"; }, 300);
  const dream = must(await db.from("dream_runs").select("status, stats").limit(1))[0];
  check("the Dream read it, finished, and wrote only proposals", dream?.status === "done" && sent().slice(from).some((r) => r.body.includes("thesis-rag")) && must(await db.from("memory_versions").select("id")).length === versions, dream);

  // ── 4. An outside AI tool ──
  const CLIENT = "https://claude.ai/oauth/claude-code-client-metadata"; const callback = `http://localhost:${listener.address().port}/callback`;
  const verifier = randomBytes(32).toString("base64url");
  await p.goto(`${base}/api/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: CLIENT, redirect_uri: callback, state: "s", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", scope: "knowledge:read evidence:read history:read", resource: `${base}/api/mcp` })}`);
  await click("button", "السماح"); await until(() => answers.length === 1);
  const tok = await (await fetch(`${base}/api/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: answers.pop().get("code"), client_id: CLIENT, redirect_uri: callback, code_verifier: verifier, resource: `${base}/api/mcp` }) })).json();
  const call = async (name, args) => { const t = await (await fetch(`${base}/api/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", authorization: `Bearer ${tok.access_token}` } })).text(); return JSON.parse(t.startsWith("{") ? t : t.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.structuredContent; };
  let hit = await call("search", { query: "thesis-rag" });
  check("before sharing, the outside tool sees nothing: AI access is not sharing", hit.results.length === 0 && !hit.more, hit);
  must(await db.from("memories").update({ external_access: "shared" }).in("id", [project.memory_id, goal.memory_id]));
  hit = await call("search", { query: "أبحاثي ومشاريعي في الرسائل العربية" });
  check("a question in other words still leads to it: found, or named beside", [...hit.results, ...(hit.more ?? [])].some((x) => x.id === project.memory_id), hit);
  let doc = await call("fetch", { id: project.memory_id });
  check("fetch gives its text, its evidence and where it came from", doc.evidence?.length > 0 && doc.text.length > 20, doc);

  // ── 5. The source changes; the item grows, its past stays ──
  await control({ set: { "github|repos|rawafid-dev/thesis-rag|readme": "# thesis-rag\n\nThis project answers questions over Arabic theses, with a cited passage for each claim.\n" } });
  await read(); const change = await pending();
  check("the change is proposed on the same item", change.length === 1 && change[0].type === "version", change);
  await approve();
  const history = await item("thesis-rag"); const mine = history.filter((v) => v.memory_id === project.memory_id && !v.sys_to).sort((x, y) => x.valid_from.localeCompare(y.valid_from));
  check("no second copy; the earlier version is kept as it was", (await count()) === 4 && mine.length === 2 && mine[0].content === project.content && mine[1].content.includes("cited passage"), mine.map((v) => v.content));
  const kept = history.find((v) => v.id === project.id);
  check("the record as first written is still there, closed rather than rewritten", kept.sys_to && kept.content === project.content && kept.valid_to === null, kept);
  const proofs = await Promise.all(mine.map(async (v) => must(await db.rpc("evidence_for", { p_version_id: v.id })).map((e) => e.quote)));
  check("each version leads to its own evidence", proofs.every((q) => q.length > 0) && JSON.stringify(proofs[0]) !== JSON.stringify(proofs[1]), proofs);
  await p.goto(`${base}/ar/evolution`);
  check("«تحوّلاتي» tells the change", (await p.evaluate("document.querySelector('main').textContent")).includes("thesis-rag"), (await text()).slice(0, 500));
  await p.shot(`${out}/evolution.png`);
  doc = await call("fetch", { id: project.memory_id });
  const changes = await call("changes", { from: "2020-01-01", to: "2030-01-01" });
  check("the outside tool gets the new text, both versions, and the change", doc.text.includes("cited passage") && doc.history.length === 2 && changes.changes.some((c) => c.id === project.memory_id), { h: doc.history, changes });

  // ── 6. The source takes a change back while it waits ──
  const old = [{ id: 1, tag_name: "v0.8", name: "", draft: false, prerelease: false, published_at: "2026-11-02T00:00:00Z" }];
  await control({ set: { "github|repos|rawafid-dev/thesis-rag|releases": [{ id: 3, tag_name: "v1.0", name: "", draft: false, prerelease: false, published_at: "2026-12-22T00:00:00Z" }, ...old] } });
  await read(); const waiting = (await pending()).length;
  await control({ set: { "github|repos|rawafid-dev/thesis-rag|releases": old } });
  await read();
  check("a change the source took back no longer waits for approval", waiting === 1 && (await pending()).length === 0, { waiting, now: (await pending()).map((x) => x.payload) });
} catch (e) { check("the run completed", false, String(e?.stack ?? e)); } finally {
  b.close(); listener.close();
  // Through the app's own deletion, on an account that holds everything: the plain admin deletion stops at a council.
  await db.auth.signInWithPassword({ email, password });
  const gone = await db.rpc("delete_account");
  const rest = await Promise.all(["memories", "memory_versions", "evidence", "sources", "proposals", "connections", "sync_runs", "mcp_grants", "mcp_requests", "council_sessions", "dream_runs"].map(async (t) => (await admin.from(t).select("id", { count: "exact", head: true }).eq("user_id", user.id)).count));
  check("deleting the account leaves nothing of it", !gone.error && rest.every((n) => !n), { e: gone.error?.message, rest });
  report.passed = report.checks.filter((c) => c.ok).length; report.total = report.checks.length;
  writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
  console.log(`${report.passed}/${report.total}`);
  setTimeout(() => process.exit(report.passed === report.total ? 0 : 1), 700);
}
