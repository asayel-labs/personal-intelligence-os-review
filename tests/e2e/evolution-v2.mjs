// «تحوّلاتي» end-to-end on the LOCAL stack: signs in as the synthetic personas, checks the
// story, evidence, period comparison (now / then), possible changes and contradictions, the record,
// an owner relabel round-trip, accessibility (the audit of screens.cjs) and takes desktop + mobile
// screenshots in Arabic and English. Drives Chrome for Testing over the DevTools protocol with
// Node's built-in WebSocket: no extra dependency.
// Usage: node tests/e2e/evolution-v2.mjs <outDir> <password-file>   (app on :3100, local stack seeded)
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = process.env.PIOS_BASE_URL || "http://localhost:3100";
const OUT = process.argv[2] || "evolution-v2";
const PASSWORD = readFileSync(process.argv[3], "utf8").trim();
const CHROME = process.env.CHROME_BIN
  || `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const auditSrc = (() => {
  const s = readFileSync(new URL("./screens.cjs", import.meta.url), "utf8");
  const i = s.indexOf("function audit(mobile) {");
  return s.slice(i, s.indexOf("\n}\n", i) + 2);
})();

// ── Minimal CDP client ──────────────────────────────────────────────────────
async function launch() {
  const dir = mkdtempSync(path.join(tmpdir(), "pios-cdp-"));
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((res, rej) => {
    let buf = "";
    proc.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
    setTimeout(() => rej(new Error("chrome did not start")), 15000);
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); if (msg.error) rej(new Error(msg.error.message)); else res(msg.result); }
    else for (const l of listeners) l(msg);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const close = () => { try { ws.close(); } catch {} proc.kill(); setTimeout(() => rmSync(dir, { recursive: true, force: true }), 500); };
  return { send, listeners, close };
}

async function newPage(b, { mobile }) {
  const { browserContextId } = await b.send("Target.createBrowserContext");
  const { targetId } = await b.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await b.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p) => b.send(m, p, sessionId);
  await s("Page.enable"); await s("Runtime.enable");
  const errors = [];
  b.listeners.push((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.text);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
  });
  const metrics = mobile ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false };
  await s("Emulation.setDeviceMetricsOverride", metrics);
  if (mobile) await s("Emulation.setTouchEmulationEnabled", { enabled: true });
  const evaluate = async (expr) => (await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate("document.readyState === 'complete' && !document.querySelector('[aria-busy=true], .skeleton')")) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    // Entrance animations scale elements: measure only once they have finished.
    await evaluate("Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 4000))]).then(() => true)");
    await new Promise((r) => setTimeout(r, 300));
  };
  const goto = async (url) => {
    const loaded = new Promise((r) => b.listeners.push((m) => m.sessionId === sessionId && m.method === "Page.loadEventFired" && r()));
    const nav = await s("Page.navigate", { url });
    await loaded; await settle();
    return nav;
  };
  const shot = async (file, { full = true } = {}) => {
    if (!full) {
      await evaluate("window.scrollTo(0, 0)");
      const { data } = await s("Page.captureScreenshot", { format: "png" });
      writeFileSync(file, Buffer.from(data, "base64"));
      return;
    }
    const h = Math.min(await evaluate("document.documentElement.scrollHeight"), 16000);
    await s("Emulation.setDeviceMetricsOverride", { ...metrics, height: h });
    await new Promise((r) => setTimeout(r, 300));
    const { data } = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(file, Buffer.from(data, "base64"));
    await s("Emulation.setDeviceMetricsOverride", metrics);
  };
  return { s, evaluate, goto, settle, shot, errors, close: () => b.send("Target.disposeBrowserContext", { browserContextId }) };
}

async function signIn(p, email) {
  await p.goto(`${BASE}/ar/sign-in`);
  await p.evaluate(`(() => {
    const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    set(document.querySelector('input[name=email]'), ${JSON.stringify(email)});
    set(document.querySelector('input[name=password]'), ${JSON.stringify(PASSWORD)});
    document.querySelector('form button[type=submit]').click();
  })()`);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (!(await p.evaluate("location.pathname")).includes("sign-in")) break;
  }
  await p.settle();
  const where = await p.evaluate("location.pathname");
  if (where.includes("sign-in")) throw new Error(`sign-in failed for ${email}`);
}

// ── Checks ──────────────────────────────────────────────────────────────────
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const text = (p, sel = "main") => p.evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
/** The history is folded under each stage: the checks read it opened. */
const openAll = (p) => p.evaluate("document.querySelectorAll('main details:not(.evs-fix)').forEach((d) => { d.open = true; }); true");
const count = (p, sel) => p.evaluate(`document.querySelectorAll(${JSON.stringify(sel)}).length`);

mkdirSync(OUT, { recursive: true });
const b = await launch();
const audits = [];
try {
  for (const form of ["desktop", "mobile"]) {
    const mobile = form === "mobile";
    // ── Noura: the main gold set ──
    const p = await newPage(b, { mobile });
    await signIn(p, "noura@pios.local");
    for (const lang of ["ar"]) { // English is not an active locale (lib/i18n/config.ts)
      const res = await p.goto(`${BASE}/${lang}/evolution`);
      const brief = (await text(p)).trim().split(/\s+/).length;
      check(`${form} noura: the page opens short, with its history folded`, brief < 600 && (await count(p, "main details[open]")) === 0, `${brief} words`);
      await openAll(p);
      const t = await text(p);
      if (lang === "ar") {
        check(`${form} noura: story renders with narrative`, t.includes("باختصار") && t.includes("تحوّل"), res.errorText ?? "");
        const chapters = await count(p, ".evs-chapter");
        check(`${form} noura: 2–8 chapters`, chapters >= 2 && chapters <= 8, `${chapters}`);
        check(`${form} noura: evidence links point to versions`, (await count(p, ".evs-evidence")) >= 10);
        check(`${form} noura: corrections kept out of the story, listed apart`, t.includes("تغيّر في السجل، لا في حياتك") && t.includes("تصحيح"));
        check(`${form} noura: rewording never shown as a transition`, !(await p.evaluate(`[...document.querySelectorAll('.evs-chapter .evs-event')].some(e => e.innerText.includes('Next.js') && e.innerText.includes('إعادة صياغة'))`)));
        check(`${form} noura: stages do not repeat what is unknown`, !(await p.evaluate("[...document.querySelectorAll('.evs-chapter')].some((e) => e.textContent.includes('لا نعرف شيئًا'))")));
        check(`${form} noura: patterns typed as inference with basis`, (await count(p, ".evs-insights .ev[data-kind=inference]")) >= 3);
      } else {
        check(`${form} noura: English story renders LTR`, (await p.evaluate("document.documentElement.dir")) === "ltr" && t.includes("In short"));
      }
      audits.push({ form, lang, page: "evolution", persona: "noura", audit: await p.evaluate(`(${auditSrc})(${mobile})`) });
      await p.shot(path.join(OUT, `${form}-${lang}-evolution-noura.png`));
      await p.shot(path.join(OUT, `${form}-${lang}-evolution-noura-first-screen.png`), { full: false });
    }
    // Compare 2024 vs 2026, now and then
    await p.goto(`${BASE}/ar/evolution?a=2024&b=2026&mode=now#evs-compare`);
    check(`${form} compare: a link to a comparison opens it`, await p.evaluate("document.getElementById('evs-compare').open"));
    await openAll(p);
    const cmpNow = await text(p, ".evs-cmp");
    check(`${form} compare now: statuses shown per domain`, ["تغيّر", "بدأ", "انتهى", "استمر"].every((w) => cmpNow.includes(w)));
    check(`${form} compare now: unknown domain in 2024 reported`, cmpNow.includes("لا نعرف شيئًا عن هذا المجال في 2024"));
    check(`${form} compare now: years printed as years`, !(await text(p, ".evs-compare-form")).includes("2,0"));
    await p.goto(`${BASE}/ar/evolution?a=2025&b=2026&mode=then#evs-compare`);
    check(`${form} compare then: mode kept`, await p.evaluate("document.querySelector('input[name=mode][value=then]').checked"));
    await p.evaluate("document.getElementById('evs-compare').scrollIntoView()");
    await p.shot(path.join(OUT, `${form}-ar-evolution-compare-then.png`));
    // Evidence: follow the first evidence link to the memory page
    await p.goto(`${BASE}/ar/evolution`);
    const href = await p.evaluate("document.querySelector('.evs-evidence')?.getAttribute('href')");
    await p.goto(`${BASE}${href}`);
    check(`${form} evidence link opens the memory with its versions`, (await p.evaluate("location.pathname")).includes("/memories/") && (await text(p)).length > 50);
    // The V1 record view
    await p.goto(`${BASE}/ar/evolution/record`);
    check(`${form} V1 record still works`, (await text(p)).includes("سجل"));
    audits.push({ form, lang: "ar", page: "record", persona: "noura", audit: await p.evaluate(`(${auditSrc})(${mobile})`) });
    await p.shot(path.join(OUT, `${form}-ar-record-noura.png`));
    check(`${form} noura: no console/page errors`, p.errors.length === 0, p.errors.slice(0, 3).join(" | "));
    await p.close();

    // ── Faisal: the hard set ──
    const f = await newPage(b, { mobile });
    await signIn(f, "faisal@pios.local");
    await f.goto(`${BASE}/ar/evolution`);
    await openAll(f);
    const ft = await text(f);
    check(`${form} faisal: possible changes marked, never certain`, (await count(f, ".evs-event[data-unsettled='1']")) >= 2 && ft.includes("تغيّر محتمل"));
    check(`${form} faisal: contradiction marked with a way to the conflicts`, (await count(f, ".evs-event .ev[data-kind=conflict]")) >= 1);
    check(`${form} faisal: narrative counts unsettled transitions`, ft.includes("غير محسوم"));
    check(`${form} faisal: the paraphrase is not called a real change`, !(await f.evaluate(`[...document.querySelectorAll('.evs-event')].some(e => e.innerText.includes('المؤلفات التاريخية') && e.innerText.includes('تغيّر حقيقي'))`)));
    check(`${form} faisal: late-recorded old fact says when it was learned`, ft.includes("سُجّل متأخرًا"));
    check(`${form} faisal: years of silence get a prologue, not a 7-year chapter`, ft.includes("قبل ذلك") && !ft.includes("يناير 2019 – يناير 2026"));
    audits.push({ form, lang: "ar", page: "evolution", persona: "faisal", audit: await f.evaluate(`(${auditSrc})(${mobile})`) });
    await f.shot(path.join(OUT, `${form}-ar-evolution-faisal.png`));
    await f.shot(path.join(OUT, `${form}-ar-evolution-faisal-first-screen.png`), { full: false });
    await f.evaluate("document.querySelector('.evs-event[data-phase=\"changed\"][data-unsettled=\"1\"] .evs-fix')?.setAttribute('open', '')");
    await f.evaluate("document.querySelector('.evs-event[data-phase=\"changed\"][data-unsettled=\"1\"]').scrollIntoView({ block: 'center' })");
    const { data } = await f.s("Page.captureScreenshot", { format: "png" });
    writeFileSync(path.join(OUT, `${form}-ar-evolution-faisal-possible-change.png`), Buffer.from(data, "base64"));
    check(`${form} faisal: no console/page errors`, f.errors.length === 0, f.errors.slice(0, 3).join(" | "));
    await f.close();
  }

  // ── Owner relabel round-trip (desktop, Faisal): the paraphrase → rewording leaves the story ──
  const r = await newPage(b, { mobile: false });
  await signIn(r, "faisal@pios.local");
  await r.goto(`${BASE}/ar/evolution`);
  await openAll(r);
  const submitted = await r.evaluate(`(() => {
    const ev = [...document.querySelectorAll('.evs-chapter .evs-event')].find(e => e.innerText.includes('المؤلفات التاريخية'));
    if (!ev) return false;
    const form = [...ev.querySelectorAll('form')].find(f => f.querySelector('select[name=label]'));
    ev.querySelector('details').open = true;
    form.querySelector('select[name=label]').value = 'rewording';
    form.querySelector('button[type=submit]').click();
    return true;
  })()`);
  for (let i = 0; i < 40 && submitted; i++) {
    await new Promise((res) => setTimeout(res, 250));
    if (!(await r.evaluate(`[...document.querySelectorAll('.evs-chapter .evs-event')].some(e => e.innerText.includes('المؤلفات التاريخية') && e.innerText.includes('تغيّر محتمل'))`))) break;
  }
  await r.goto(`${BASE}/ar/evolution`);
  await openAll(r);
  const after = await text(r);
  check("relabel: the owner's label removes the paraphrase from the story", submitted && !(await r.evaluate(`[...document.querySelectorAll('.evs-chapter .evs-event')].some(e => e.innerText.includes('المؤلفات التاريخية') && e.innerText.includes('تغيّر'))`)));
  check("relabel: it appears in the record with the owner's label", after.includes("صنّفته أنت"));
  await r.close();
} finally {
  b.close();
}
writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ base: BASE, at: new Date().toISOString(), results, audits }, null, 2));
const failed = results.filter((x) => !x.ok).length;
const issues = audits.flatMap((a) => a.audit.issues.map((i) => `${a.form}/${a.lang}/${a.page}/${a.persona}: ${i.rule} ×${i.count} ${i.sample.join(", ")}`));
console.log(`\n${results.length - failed}/${results.length} checks passed; accessibility issues: ${issues.length}`);
for (const i of issues) console.log(`  a11y ${i}`);
process.exit(failed ? 1 : 0);
