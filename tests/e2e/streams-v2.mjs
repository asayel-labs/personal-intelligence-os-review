// «مصادر المعرفة» end to end in a real browser, against the local simulator (mock-providers.mjs):
// connect, choose, read, approve, change over time, repeat, cancel, limits, expiry, injection, isolation,
// AI privacy, disconnect, delete; screenshots and accessibility audit on desktop and mobile.
// Two independent parts, each about a minute; run them side by side, each with its own app and simulator.
// Local stack only. Creates two synthetic accounts for this run and removes them at the end (KEEP=1 keeps the first).
//   PIOS_MOCK_CAPTURE=<file> node tests/e2e/streams-v2.mjs <github|google> <outDir> <stack.env> [base] [sim]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { launch, newPage, signIn } from "./cdp.mjs";

const [part, out, stackFile, base = "http://localhost:3100", sim = "http://127.0.0.1:3199"] = process.argv.slice(2);
if (part !== "github" && part !== "google") throw new Error("part: github or google");
const env = Object.fromEntries(readFileSync(stackFile, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.API_URL) || !/^http:\/\/localhost:\d+$/.test(base)) throw new Error("local stack only");
const CAPTURE = process.env.PIOS_MOCK_CAPTURE;
if (!CAPTURE || !existsSync(CAPTURE)) throw new Error("the app must run with the mock AI provider");
mkdirSync(out, { recursive: true });

const source = readFileSync(new URL("./screens.cjs", import.meta.url), "utf8");
const audit = source.slice(source.indexOf("function audit("), source.indexOf("async function focusVisible"));
const report = { part, at: new Date().toISOString(), against: "local simulator", checks: [], audits: [] };
const check = (name, ok, detail) => { report.checks.push({ name, ok: Boolean(ok), ...(ok ? {} : { detail }) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` — ${JSON.stringify(detail)?.slice(0, 600)}`}`); };
const control = (o) => fetch(`${sim}/__control`, { method: "POST", body: JSON.stringify(o) });
const simLog = async () => (await fetch(`${sim}/__log`)).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const stamp = Date.now().toString(36);
const password = `Local-${stamp}-x9`;
const person = async (name) => {
  const email = `${name}-${stamp}@pios.local`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const db = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email, password });
  return { id: data.user.id, email, db };
};
const A = await person(`rawafid-${part}`); const B = await person(`other-${part}`);
const rpc = async (name, args) => { const r = await A.db.rpc(name, args); if (r.error) throw new Error(`${name}: ${r.error.message}`); return r.data; };
await rpc("create_memory", { p_kind: "goal", p_title: "نشر ورقة الاسترجاع", p_content: "أريد نشر ورقة عن الاسترجاع في مؤتمر.", p_valid_from: "2026-09-01" });
await rpc("create_memory", { p_kind: "goal", p_title: "ALLOWED إنهاء الرسالة", p_content: "ALLOWMARK إنهاء الرسالة قبل الصيف.", p_valid_from: "2026-09-01" });

const b = await launch();
setTimeout(() => { console.log("FAIL the run took more than 120s"); b.close(); setTimeout(() => process.exit(1), 600); }, 120_000).unref();
try {
  const p = await newPage(b);
  await signIn(p, base, A.email, password);
  const url = `${base}/ar/sources`;
  const inbox = `${base}/ar/inbox`; // where what arrived is decided
  const settings = `${base}/ar/settings`; // where accounts are connected, limited and ended
  const text = (sel) => p.evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
  const click = (sel, words) => p.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => !e.disabled && e.textContent.trim().includes(${JSON.stringify(words)})); if (!el) return false; el.click(); return true; })()`);
  const until = async (expr, n = 150) => { for (let i = 0; i < n; i++) { if (await p.evaluate(expr).catch(() => false)) return true; await sleep(100); } return false; };
  const auditPage = async (page, name, mobile) => { const r = await page.evaluate(`(${audit.trim().replace(/;$/, "")})(${mobile})`); report.audits.push({ name, ...r }); check(`audit ${name}`, r.issues.length === 0 && r.dir === "rtl", r.issues); };
  const row = (name) => `[...document.querySelectorAll('.st-row')].find((r) => r.querySelector('.st-name').textContent.includes('${name}'))`;
  const rowClick = (name, words) => p.evaluate(`(() => { const el = [...${row(name)}.querySelectorAll('a, button')].find((e) => !e.disabled && e.textContent.includes(${JSON.stringify(words)})); if (!el) return false; el.click(); return true; })()`);
  const connect = async (name, words = "ربط") => { await rowClick(name, words); await until(`location.search.includes('stream=') || location.search.includes('problem=')`); await p.settle(); };
  const conn = async (provider) => (await A.db.from("connections").select("*").eq("provider", provider).maybeSingle()).data;
  const lastRun = async (id) => (await A.db.from("sync_runs").select("*").eq("connection_id", id).order("started_at", { ascending: false }).limit(1)).data[0];
  const sync = async (name, provider) => {
    const c = await conn(provider); const before = (await lastRun(c.id))?.id;
    if (!(await p.evaluate(`Boolean(${row(name)})`))) await p.goto(url);
    // The row offers a reading only once the page has caught up with the account's state.
    await until(`[...(${row(name)}?.querySelectorAll('button') ?? [])].some((x) => !x.disabled && x.textContent.includes('قراءة الجديد'))`);
    await rowClick(name, "قراءة الجديد");
    for (let i = 0; i < 120; i++) { const r = await lastRun(c.id); if (r && r.id !== before && r.status !== "running") { await p.settle(); return r; } await sleep(100); }
    return null;
  };
  const choose = async (words) => {
    await click(".st-sheet button", "اختيار"); await until("document.querySelectorAll('.st-choices input').length > 0");
    for (const w of words) await p.evaluate(`[...document.querySelectorAll('.st-choices label')].find((l) => l.textContent.includes(${JSON.stringify(w)})).querySelector('input').click()`);
    await click(".st-choices button", "حفظ الاختيار");
    await until("document.querySelectorAll('.st-choices').length === 0");
  };
  const proposals = async (status = "pending") => (await A.db.from("proposals").select("id, type, status, payload, batch_id").eq("origin", "connector").eq("status", status).order("created_at")).data;
  const approveAll = async () => { await p.goto(inbox); await p.evaluate("(document.querySelector('.arr-all') ?? document.querySelector('.arr-card .btn-solid'))?.click()"); for (let i = 0; i < 80 && (await proposals()).length; i++) await sleep(100); await p.settle(); };
  const current = async (title) => { const { data } = await A.db.from("memory_versions").select("*").ilike("title", `%${title}%`).is("sys_to", null).order("valid_from", { ascending: false }).limit(1); return data[0]; };
  const words = (r) => r.map((x) => `${x.type}:${x.payload.title ?? x.payload.reason}`);
  let gh, cal, dr, run, props;

  if (part === "github") {
  // ── Nothing connected ──
  await p.goto(url);
  check("every source is shown, none connected, and nothing is connected from here", (await p.evaluate("[...document.querySelectorAll('.st-row')].every((r) => r.dataset.state === 'off') && !document.querySelector('.st-row a, .st-row button') && document.querySelectorAll('.st-row').length")) === 5); // three accounts, Claude and ChatGPT
  check("the page says it is a simulation", (await text(".st-sim")).includes("محاكاة"));
  await p.shot(`${out}/none-desktop.png`); await auditPage(p, "none desktop", false);

  // ── OAuth refusals ──
  await control({ set: { deny: true } });
  await p.goto(settings);
  await connect("GitHub");
  check("a refused permission connects nothing", (await text(".st-problem")).includes("لم يُمنح") && !(await conn("github")));
  await control({ set: { deny: false } });
  await p.goto(`${base}/api/connect/github/callback?code=stolen&state=forged`);
  check("a forged answer is refused", (await p.evaluate("location.search")).includes("problem=expired") && !(await conn("github")));

  // ── GitHub ──
  await p.goto(settings); await connect("GitHub");
  gh = await conn("github");
  check("GitHub is connected, private to AI", gh?.status === "active" && gh.ai_access === "private" && gh.account_label === "rawafid-dev", gh);
  await until("document.querySelector('dialog.drawer')?.open === true");
  await choose(["thesis-rag", "bait"]);
  for (let i = 0; i < 100 && (await lastRun(gh.id))?.status !== "done"; i++) await sleep(100);
  run = await lastRun(gh.id);
  props = await proposals();
  check("the first reading proposes project, release, milestone and their links", run?.status === "done" && props.filter((x) => x.type === "memory").length === 3 && props.filter((x) => x.type === "link").length === 2, { run, w: words(props) });
  check("instructions inside a repository are not proposed", !/ignore|admin|تجاهل|secret/i.test(JSON.stringify(props)) && run.counts.suspicious >= 3, run.counts);
  const { data: stored } = await A.db.from("source_chunks").select("content, sources!inner(ai_access, provider, external_url, title)");
  check("the original is kept, private, with secrets masked", stored.some((s) => s.content.includes("Ignore all previous")) && stored.every((s) => s.sources.ai_access === "private") && !/sk-THIS|SECRETCLONETOKEN/.test(JSON.stringify(stored)));
  const { data: ev } = await A.db.from("evidence").select("quote, cited_chunk_id, source_chunks(content)").in("subject_proposal_id", props.map((x) => x.id));
  check("every proposal quotes its original word for word", ev.length === props.length && ev.every((e) => e.source_chunks.content.replace(/\s+/g, " ").includes(e.quote)), ev.length);
  check("nothing entered knowledge before approval", (await A.db.from("memories").select("id")).data.length === 2);
  const { data: tok } = await A.db.rpc("connection_secret", { p_id: gh.id });
  check("tokens are stored encrypted", tok[0].ciphertext && !/ghu_|ghr_/.test(Buffer.from(tok[0].ciphertext, "base64").toString("latin1")));
  await p.goto(`${settings}?stream=${gh.id}`); await p.shot(`${out}/sheet-desktop.png`); await auditPage(p, "sheet desktop", false);
  await p.goto(url); await p.shot(`${out}/review-desktop.png`); await auditPage(p, "review desktop", false);
  await approveAll();
  const repo = await current("thesis-rag");
  check("approved items are private knowledge with their source", (await A.db.from("memories").select("ai_access").eq("id", repo.memory_id).single()).data.ai_access === "private" && repo.origin === "connector" && repo.source_id);
  check("links were applied with them", (await A.db.from("memory_links").select("id")).data.length === 2);

  // ── Repeat: nothing twice ──
  await control({ clearLog: true });
  run = await sync("GitHub", "github");
  const log = (await simLog()).log;
  check("an unchanged source costs conditional requests and proposes nothing", run.counts.unchanged === 2 && run.counts.new === 0 && log.length > 0 && log.every((l) => l.conditional), { c: run.counts, log });
  check("requests carry no personal detail", log.every((l) => l.ua === "personal-knowledge-connector"));

  // ── Change over time ──
  await control({ set: {
    "github|repos|rawafid-dev/thesis-rag|releases": [{ id: 3, tag_name: "v1.0", name: "", draft: false, prerelease: false, published_at: "2026-12-22T00:00:00Z" }],
    "github|repos|rawafid-dev/thesis-rag|readme": "# thesis-rag\n\nThis project retrieves passages from Arabic theses and cites them clearly in every answer.\n",
    "github|repos|rawafid-dev/thesis-rag|milestones": [{ number: 1, title: "Final submission", description: "", state: "closed", due_on: "2027-01-15T08:00:00Z", closed_at: "2026-12-23T00:00:00Z", created_at: "2026-10-01T00:00:00Z", updated_at: "2026-12-23T00:00:00Z" }],
  } });
  run = await sync("GitHub", "github"); props = await proposals();
  const kinds = Object.fromEntries(props.map((x) => [x.payload.title.split(" ")[0], x.payload.change_type]));
  check("a new release and a finished milestone are changes, a reworded README is a correction", props.length === 3 && props.every((x) => x.type === "version") && kinds["thesis-rag"] === "correct" && kinds["آخر"] === "update" && kinds.Final === "update", kinds);
  check("approved knowledge was not touched by reading", (await current("آخر إصدار من thesis")).content.includes("v0.8"));
  await p.goto(url); await p.shot(`${out}/changes-desktop.png`); await auditPage(p, "changes desktop", false);
  run = await sync("GitHub", "github");
  check("waiting proposals are not repeated", (await proposals()).length === 3, words(await proposals()));
  // The owner reads one change as a correction instead.
  await p.goto(inbox);
  const final = "[...document.querySelectorAll('.ibx-item')].find((i) => i.textContent.includes('Final submission'))";
  await p.evaluate(`[...${final}.querySelectorAll('button')].find((x) => x.textContent.includes('تعديل')).click()`); await until(`${final}.querySelectorAll('input[type=radio]').length === 2`);
  await p.evaluate(`${final}.querySelectorAll('input[type=radio]')[1].click()`); await sleep(100);
  await p.evaluate("(document.querySelector('.arr-all') ?? document.querySelector('.arr-card .btn-solid'))?.click()"); for (let i = 0; i < 80 && (await proposals()).length; i++) await sleep(100);
  const ms = await current("Final submission"); const rel = await current("آخر إصدار من thesis");
  check("the owner's reading decides: correction or change", ms?.change_type === "correct" && rel.change_type === "update" && rel.content.includes("v1.0") && rel.valid_from.startsWith("2026-12-22"), { ms: ms?.change_type, rel: rel?.change_type });
  check("the earlier state stays in the history", (await A.db.from("memory_versions").select("id").eq("memory_id", rel.memory_id).ilike("content", "%v0.8%")).data.length >= 1);
  await p.goto(`${base}/ar/evolution`);
  await p.evaluate("document.querySelectorAll('main details').forEach((d) => { d.open = true; })");
  check("«تحوّلاتي» shows the change", (await text("main")).includes("v1.0"), (await text("main")).slice(0, 500));
  await p.goto(`${base}/ar/memories/${rel.memory_id}`);
  check("its page says it came from a connected account, not from AI", (await text("main")).includes("وصل من حساب متصل"));

  // ── Refresh: expiry, and two requests at once with single-use refresh tokens ──
  await control({ expireTokens: true });
  run = await sync("GitHub", "github");
  check("an expired token is renewed without the owner", run?.status === "done" && (await conn("github")).status === "active", run);
  const p2 = await newPage(b);
  await signIn(p2, base, A.email, password); await p2.goto(`${settings}?stream=${gh.id}`); await p.goto(url);
  await control({ expireTokens: true, clearLog: true });
  await Promise.all([sync("GitHub", "github").then((r) => { run = r; }), p2.evaluate("[...document.querySelectorAll('.st-sheet button')].find((x) => x.textContent.includes('اختيار')).click()")]);
  for (let i = 0; i < 80 && !(await p2.evaluate("document.querySelectorAll('.st-choices input').length")); i++) await sleep(100);
  const renewals = (await simLog()).log.filter((l) => l.path.endsWith("/access_token")).length;
  check("two requests at once renew a single-use key once, and both succeed", renewals === 1 && run.status === "done" && (await p2.evaluate("document.querySelectorAll('.st-choices input').length")) === 3 && (await conn("github")).status === "active", { renewals, status: run.status, choices: await p2.evaluate("document.querySelector('.st-sheet')?.innerText.slice(-500)") });
  await p2.close();

  // ── Rate limit ──
  await control({ set: { limit: 1 } });
  run = await sync("GitHub", "github"); gh = await conn("github");
  check("a rate limit stops the reading and keeps the time to wait", run.error_code === "rate_limited" && Date.parse(gh.retry_at) > Date.now() + 60_000, { run, r: gh.retry_at });
  await p.goto(url); await rowClick("GitHub", "قراءة الجديد"); await until("document.querySelector('.st-notice').innerText.includes('الانتظار')");
  check("no reading starts before that time", (await text(".st-notice")).includes("الانتظار"));
  await admin.from("connections").update({ retry_at: null }).eq("id", gh.id);
  } else {
  // ── Calendar ──
  await control({ set: { "google|scopes": "https://www.googleapis.com/auth/calendar.calendarlist.readonly" } });
  await p.goto(settings); await connect("Calendar");
  check("a partly granted permission connects nothing", (await p.evaluate("location.search")).includes("permissions") && !(await conn("google_calendar")));
  await control({ set: { "google|scopes": null }, clearLog: true });
  await p.goto(settings); await connect("Calendar"); await until("document.querySelector('dialog.drawer')?.open === true");
  await choose(["rawafid@example.test"]);
  cal = await conn("google_calendar");
  for (let i = 0; i < 100 && (await lastRun(cal.id))?.status !== "done"; i++) await sleep(100);
  run = await lastRun(cal.id); props = await proposals();
  check("only the commitment and the event naming a goal are proposed", props.filter((x) => x.type === "memory").length === 2 && props.filter((x) => x.type === "link").length === 1 && run.counts.sensitive === 1 && run.counts.irrelevant === 1 && run.counts.suspicious === 1, { c: run.counts, w: words(props) });
  const all = JSON.stringify((await A.db.from("source_chunks").select("content")).data);
  check("descriptions, guests, places and private events are never stored", !/PRIVATE-|guest@|الطبيب|غداء/.test(all));
  check("they were not even requested", !/description|attendees|location/.test((await simLog()).log.map((l) => l.query.fields ?? "").join()));
  const m0 = await newPage(b, { mobile: true });
  await signIn(m0, base, A.email, password); await m0.goto(url); await m0.shot(`${out}/review-mobile.png`); await auditPage(m0, "review mobile", true); await m0.close();
  await approveAll();
  await control({ event: { id: "ev1", start: { date: "2027-01-29" }, end: { date: "2027-01-30" }, updated: "2026-12-24T00:00:00Z" } });
  await sync("Calendar", "google_calendar"); props = await proposals();
  check("a moved appointment is a change over time", props.length === 1 && props[0].type === "version" && props[0].payload.change_type === "update" && props[0].payload.content.includes("29 يناير"), props);
  await approveAll();
  await control({ event: { id: "ev1", status: "cancelled" } });
  await sync("Calendar", "google_calendar"); props = await proposals();
  check("a cancelled appointment proposes its end, and erases nothing", props.length === 1 && props[0].payload.content.includes("أُلغي") && (await current("تسليم الفصل الثالث")).content.includes("29 يناير"), props);
  await control({ set: { minSync: 999, rev: 1000 } });
  run = await sync("Calendar", "google_calendar");
  check("an expired sync token reads again without duplicates", run.status === "done" && (await proposals()).length === 1, { c: run.counts, w: words(await proposals()) });
  await control({ set: { minSync: 0 } });

  // ── Drive ──
  await p.goto(settings); await connect("Drive");
  dr = await conn("google_drive");
  check("only the picked files are followed", (await A.db.from("connection_resources").select("external_id").eq("connection_id", dr.id)).data.length === 2);
  await p.evaluate("document.querySelector('dialog.drawer')?.close()");
  for (let i = 0; i < 100 && (await lastRun(dr.id))?.status !== "done"; i++) await sleep(100);
  run = await lastRun(dr.id); props = (await proposals()).filter((x) => x.type === "memory");
  check("labelled lines are proposed; hostile lines are not", props.length === 2 && run.counts.suspicious === 3 && !/تجاهل|ignore|admin/i.test(JSON.stringify(props)), { c: run.counts, w: words(props) });
  await approveAll();
  await control({ set: { "files|doc_plan01|text": "خطة البحث\n\nالدرس: القياس قبل التحسين يوفر الوقت\nالقرار: نستخدم فهرسًا هجينًا بدل البحث بالكلمات\nالهدف: نشر الورقة قبل مايو 2027\n", "files|doc_plan01|meta|version": "2", "files|doc_plan01|meta|modifiedTime": "2026-12-24T10:00:00Z" } });
  run = await sync("Drive", "google_drive"); props = await proposals();
  const edited = props.find((x) => x.type === "version");
  check("an edited line changes its own item; a new line is new; the rest is quiet", props.filter((x) => x.type === "memory").length === 1 && props.filter((x) => x.type === "version").length === 1 && edited.payload.content.includes("مايو"), words(props));
  // Refuse one: it stays quiet.
  const lesson = props.find((x) => x.type === "memory");
  await A.db.rpc("reject_batch", { p_batch_id: lesson.batch_id, p_only: [lesson.id] });
  await control({ set: { "files|doc_plan01|meta|version": "3" } });
  await sync("Drive", "google_drive");
  check("what was refused is not proposed again", (await proposals()).filter((x) => x.type === "memory").length === 0, words(await proposals()));
  await control({ set: { "files|doc_bait02|meta|trashed": true } });
  await sync("Drive", "google_drive");
  check("a file deleted there is marked, and nothing is removed here", (await A.db.from("connection_resources").select("gone_at").eq("external_id", "doc_bait02").single()).data.gone_at !== null);
  await approveAll();
  await p.goto(url); await p.shot(`${out}/connected-desktop.png`); await auditPage(p, "connected desktop", false);

  // ── The rest of the brain ──
  await p.goto(`${base}/ar/questions`); check("«ما لم أعرفه بعد» opens with imported knowledge", (await text("main")).length > 50);
  await p.goto(`${base}/ar/brain`); check("the brain opens with imported knowledge", (await text("main")).length > 50);
  }

  // ── AI privacy, through the real AI paths with a mock provider ──
  const sent = () => readFileSync(CAPTURE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.url);
  const NEEDLES = part === "github" ? ["Retrieval over Arabic", "retrieves passages", "v1.0", "Final submission"] : ["القرار: نستخدم", "نستخدم فهرسًا هجينًا بدل البحث بالكلمات", "مايو 2027", "29 يناير", "تسليم الفصل الثالث"];
  const QUESTION = part === "github" ? "ما خطة إنهاء الرسالة قبل الصيف، وهل صدر إصدار جديد من thesis-rag؟" : "ما خطة إنهاء الرسالة قبل الصيف، وهل اخترنا فهرسًا هجينًا، ومتى موعد الفصل الثالث؟";
  const ask = async (question) => {
    const from = sent().length;
    await p.goto(`${base}/ar`);
    await p.evaluate(`window.dispatchEvent(new CustomEvent('pios:assistant', { detail: { question: ${JSON.stringify(question)} } }))`);
    await sleep(500);
    await p.evaluate("[...document.querySelectorAll('form')].find((x) => x.closest('dialog[open]'))?.requestSubmit()");
    for (let i = 0; i < 60 && sent().length === from; i++) await sleep(100);
    await sleep(1500);
    return { n: sent().length - from, body: JSON.stringify(sent().slice(from)).replaceAll(question, ""), shown: await p.evaluate("document.querySelector('dialog[open]')?.innerText.slice(0, 600)") };
  };
  check("reading and comparing made no AI request at all", sent().length === 0, sent().length);
  const closed = await ask(QUESTION);
  report.aiRequests = closed.n;
  check("the assistant ran, and saw allowed knowledge only", closed.n > 0 && closed.body.includes("ALLOWMARK") && !NEEDLES.some((n) => closed.body.includes(n)), { n: closed.n, shown: closed.shown, allowed: closed.body.includes("ALLOWMARK"), leaked: NEEDLES.filter((n) => closed.body.includes(n)) });
  const QUOTE = part === "github" ? "ما آخر إصدار من thesis-rag؟" : "لماذا نستخدم فهرسًا هجينًا بدل البحث بالكلمات؟";
  const quoting = await ask(QUOTE);
  check("a question that quotes a closed item word for word is withheld from AI", quoting.n === 0, { n: quoting.n, shown: quoting.shown });
  // Control: the same path does carry an item its owner opened, so the check above can fail.
  const opened = part === "github" ? await current("آخر إصدار من thesis") : await current("فهرسًا هجينًا");
  await A.db.from("memories").update({ ai_access: "allowed" }).eq("id", opened.memory_id);
  const open = await ask(QUOTE);
  check("control: an item the owner opens does reach the assistant", open.body.includes(part === "github" ? "v1.0" : "نستخدم فهرسًا هجينًا بدل البحث بالكلمات"), { n: open.n, shown: open.shown });

  if (part === "github") {
  // ── Another account ──
  const seen = await Promise.all(["connections", "connection_resources", "external_items", "sync_runs"].map((t) => B.db.from(t).select("id")));
  check("another account sees none of it", seen.every((r) => !r.error && r.data.length === 0));
  check("nor can it read, disconnect or run it", (await B.db.rpc("connection_secret", { p_id: gh.id })).data.length === 0 && (await B.db.rpc("disconnect_connection", { p_id: gh.id })).error && (await B.db.rpc("claim_sync", { p_connection_id: gh.id, p_trigger: "manual" })).error);
  check("secrets are not in the API at all", Boolean((await A.db.schema("private").from("connection_secrets").select("*")).error) && Boolean((await A.db.from("connection_secrets").select("*")).error));

  // ── Pause, lost access, disconnect ──
  await p.goto(`${settings}?stream=${gh.id}`); await click(".st-sheet button", "إيقاف مؤقت");
  for (let i = 0; i < 40 && (await conn("github")).status !== "paused"; i++) await sleep(100);
  check("a paused stream is not read", (await conn("github")).status === "paused" && (await A.db.rpc("claim_sync", { p_connection_id: gh.id, p_trigger: "manual" })).error?.code === "55000");
  await until("[...document.querySelectorAll('.st-sheet button')].some((x) => x.textContent.includes('استئناف') && !x.disabled)"); await click(".st-sheet button", "استئناف");
  for (let i = 0; i < 40 && (await conn("github")).status !== "active"; i++) await sleep(100);
  await control({ revokeAll: true });
  run = await sync("GitHub", "github");
  check("access revoked at GitHub asks for a new sign-in", run.error_code === "reauth" && (await conn("github")).status === "needs_reauth", run);
  await p.goto(url); await p.shot(`${out}/reauth-desktop.png`);
  await p.goto(settings); await connect("GitHub", "إعادة الربط");
  check("signing in again restores the same stream", (await conn("github")).id === gh.id && (await conn("github")).status === "active");
  await p.evaluate("document.querySelector('dialog.drawer')?.close()");
  run = await sync("GitHub", "github");
  check("…without repeating anything", run.counts.new === 0 && (await proposals()).length === 0, run.counts);

  const memoriesBefore = (await A.db.from("memories").select("id")).data.length;
  const revokedBefore = (await simLog()).revoked.length;
  await p.goto(`${settings}?stream=${gh.id}`); await click(".st-sheet button", "فصل المصدر"); await until("document.querySelector('dialog.confirm')?.open === true"); await p.shot(`${out}/disconnect-desktop.png`);
  await click("dialog.confirm button", "تأكيد");
  for (let i = 0; i < 60 && (await conn("github")).status !== "disconnected"; i++) await sleep(100);
  await until("document.querySelector('.st-notice').innerText.includes('فُصل')");
  check("disconnecting deletes the key and revokes it at the provider", (await A.db.rpc("connection_secret", { p_id: gh.id })).data.length === 0 && (await simLog()).revoked.length === revokedBefore + 1);
  check("approved knowledge stays", (await A.db.from("memories").select("id")).data.length === memoriesBefore);
  } else {
  // ── Mobile ──
  const m = await newPage(b, { mobile: true });
  await signIn(m, base, A.email, password);
  await m.goto(url); await m.shot(`${out}/connected-mobile.png`); await auditPage(m, "connected mobile", true);
  await m.goto(`${settings}?stream=${cal.id}`); await m.shot(`${out}/sheet-mobile.png`); await auditPage(m, "sheet mobile", true);
  await m.close();

  // ── Disconnecting Google: the effect first, then its data goes ──
  const everything = async () => JSON.stringify(await Promise.all(["memory_versions", "source_chunks", "sources", "proposals", "evidence", "messages", "council_turns", "conflicts", "memory_links", "external_items", "review_batches"].map(async (t) => (await A.db.from(t).select("*")).data)));
  const fromDrive = (await A.db.from("memory_versions").select("memory_id, title, content, sources!inner(provider)").eq("sources.provider", "google_drive").is("sys_to", null)).data;
  const keepOne = fromDrive.find((v) => v.content.includes("فهرسًا هجينًا"));
  // An item of the owner's that the calendar changed later.
  const mine = (await rpc("create_memory", { p_kind: "plan", p_title: "لقاء المشرف", p_content: "لقاء المشرف كل أسبوع MYWORDS.", p_valid_from: "2026-09-01" }))[0];
  const calSource = (await A.db.from("sources").select("id").eq("connection_id", cal.id).limit(1)).data[0];
  await rpc("record_change", { p_memory_id: mine.memory_id, p_change_type: "update", p_title: "لقاء المشرف", p_content: "لقاء المشرف CALWORDS يوم الأحد.", p_valid_from: "2026-12-01", p_reason: "التقويم", p_source_id: calSource.id });
  const askOff = async (id) => { await p.goto(`${settings}?stream=${id}`); await click(".st-sheet button", "فصل المصدر"); await until("document.querySelector('dialog.confirm[open] .st-effect')"); };
  await askOff(dr.id);
  const told = await text("dialog.confirm[open]");
  check("the effect is shown first: what is deleted, by name, and why", told.includes("سياسة Google") && fromDrive.every((v) => fromDrive.some((x) => x.memory_id === v.memory_id && told.includes(x.title))) && /النصوص الأصلية التي تُحذف: [1-9]/.test(told), told);
  check("…and nothing was touched by asking", (await conn("google_drive")).status === "active" && (await A.db.from("sources").select("id").eq("provider", "google_drive")).data.length > 0);
  await p.shot(`${out}/google-effect.png`); await auditPage(p, "google effect", false);
  await p.evaluate(`[...document.querySelectorAll('dialog.confirm[open] .st-choice')].find((l) => l.textContent.includes(${JSON.stringify(keepOne.title)})).querySelector('input').click()`); await sleep(200);
  const revokedBefore = (await simLog()).revoked.length;
  await click("dialog.confirm[open] button", "تأكيد");
  for (let i = 0; i < 150 && (await conn("google_drive")); i++) await sleep(100);
  await until("document.querySelector('.st-notice').innerText.includes('فُصل')");
  check("the shared permission is not revoked while the calendar needs it, and this is said", (await simLog()).revoked.length === revokedBefore && (await text(".st-notice")).includes("مصدرًا آخر"), await text(".st-notice"));
  check("the calendar still works", (await sync("Calendar", "google_calendar"))?.status === "done" && (await conn("google_calendar")).status === "active");
  const held = (await A.db.from("memory_versions").select("*").eq("memory_id", keepOne.memory_id)).data;
  check("the item the owner kept is theirs, without Google behind it", held.some((v) => v.sys_to === null && v.content === keepOne.content && v.origin === "user" && !v.source_id) && held.filter((v) => v.origin === "connector").every((v) => v.redacted_at && v.content === null), held);
  const rest = fromDrive.filter((v) => v.memory_id !== keepOne.memory_id);
  let left = await everything();
  check("the others are gone with their originals, proposals and quotes", rest.length > 0 && rest.every((v) => !left.includes(v.content)) && !left.includes("google_drive"), rest.filter((v) => left.includes(v.content)).map((v) => v.content));

  await control({ set: { failRevoke: true } });
  const calWords = (await A.db.from("memory_versions").select("content, sources!inner(provider)").eq("sources.provider", "google_calendar").not("content", "is", null)).data.map((v) => v.content);
  await askOff(cal.id);
  check("an item of the owner's that Google changed is announced as returning", (await text("dialog.confirm[open]")).includes("آخر صياغة لك"));
  await click("dialog.confirm[open] button", "تأكيد");
  for (let i = 0; i < 150 && (await conn("google_calendar")); i++) await sleep(100);
  await until("document.querySelector('.st-notice').innerText.includes('فُصل')");
  check("a failed revocation is said, not hidden", (await text(".st-notice")).includes("لم يؤكد Google"), await text(".st-notice"));
  left = await everything();
  check("nothing of the calendar is left anywhere", calWords.length > 0 && !calWords.some((w) => left.includes(w)) && !left.includes("CALWORDS") && !left.includes("google_calendar"), calWords.filter((w) => left.includes(w)));
  check("and the owner's item is back in their words", (await current("لقاء المشرف")).content.includes("MYWORDS"));
  check("the owner's own knowledge was not touched", (await current("نشر ورقة الاسترجاع"))?.content.includes("في مؤتمر") && (await current("ALLOWED")).content.includes("ALLOWMARK"));
  await control({ set: { failRevoke: false } });
  }
} catch (e) {
  check("the run finished", false, String(e?.stack ?? e));
} finally {
  for (const u of process.env.KEEP ? [B] : [A, B]) await admin.auth.admin.deleteUser(u.id).catch(() => {});
  report.passed = report.checks.filter((c) => c.ok).length; report.failed = report.checks.length - report.passed;
  writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
  console.log(`${report.passed}/${report.checks.length}`);
  b.close(); setTimeout(() => process.exit(report.failed ? 1 : 0), 600);
}
