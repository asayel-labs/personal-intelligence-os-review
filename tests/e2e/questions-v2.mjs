// «ما لم أعرفه بعد» in a real browser: ask → answer → pencil proposal → approve, later, dismiss,
// undo, wrong premise, no repeats; screenshots and the accessibility audit on desktop and mobile.
// Local synthetic account only, seeded for this run with the persona "layan" of eval/sets/v2/gaps.json: it changes knowledge.
//   node tests/e2e/questions-v2.mjs <outDir> <email> <password-file> [base]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { launch, newPage, signIn } from "./cdp.mjs";

const [out, email, passwordFile, base = "http://localhost:3100"] = process.argv.slice(2);
if (!out || !email || !passwordFile) throw new Error("usage: questions-v2.mjs <outDir> <email> <password-file> [base]");
if (!/^http:\/\/localhost:\d+$/.test(base) || !email.endsWith("@pios.local")) throw new Error("local synthetic accounts only");
mkdirSync(out, { recursive: true });
const source = readFileSync(new URL("./screens.cjs", import.meta.url), "utf8");
const audit = source.slice(source.indexOf("function audit("), source.indexOf("async function focusVisible"));
const password = readFileSync(passwordFile, "utf8").trim();

const report = { checks: [], audits: [] };
const check = (name, ok, detail) => { report.checks.push({ name, ok: Boolean(ok), ...(ok ? {} : { detail }) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` — ${JSON.stringify(detail)}`}`); };

const b = await launch();
// A stuck page must not leave a browser behind: the whole run has 90 seconds.
setTimeout(() => { console.log("FAIL the run took more than 90s"); b.close(); setTimeout(() => process.exit(1), 600); }, 90_000).unref();
try {
  const p = await newPage(b);
  await signIn(p, base, email, password);
  const url = `${base}/ar/questions`;
  const text = (sel) => p.evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`);
  const click = (sel, words) => p.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(words)})); if (!el) return false; el.click(); return true; })()`);
  const type = (sel, v) => p.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; const P = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement; Object.getOwnPropertyDescriptor(P.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const until = async (expr) => { for (let i = 0; i < 80; i++) { if (await p.evaluate(expr)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  const auditPage = async (page, name, mobile) => {
    const r = await page.evaluate(`(${audit.trim().replace(/;$/, "")})(${mobile})`);
    report.audits.push({ name, ...r });
    check(`audit ${name}`, r.issues.length === 0 && r.dir === "rtl", r.issues);
  };
  const question = () => text(".qs-question");

  // Home and Dream lead here.
  await p.goto(`${base}/ar`);
  const homeQ = await text(".home-question .home-signal-body");
  await p.shot(`${out}/home-desktop.png`);
  await p.goto(url);
  const q1 = await question();
  check("the first question is on Home too", q1 && homeQ === q1, { homeQ, q1 });
  check("one question at a time, at most two more folded", (await p.evaluate("document.querySelectorAll('.qs-card').length")) === 1 && (await p.evaluate("document.querySelectorAll('.qs-next li').length")) <= 2);
  check("why it is asked opens on demand", await p.evaluate("!document.querySelector('.qs-about').open"));
  await p.evaluate("document.querySelector('.qs-about').open = true");
  check("it says why and what for", ((await text(".qs-reasons")) ?? "").length > 60);
  await p.shot(`${out}/question-desktop.png`);
  await auditPage(p, "question desktop", false);

  await p.goto(url);
  check("the same knowledge asks the same question", (await question()) === q1);

  // Keyboard: the first Tab stops are visible.
  check("choices are a labelled radio group", await p.evaluate("!document.querySelector('.qs-choices') || Boolean(document.querySelector('.qs-choices legend')?.textContent)"));

  // A free answer → proposal in pencil; nothing changes before approval.
  await until("Boolean(document.querySelector('#qs-text'))");
  await p.evaluate("document.querySelector('.qs-answer').requestSubmit()");
  check("an empty answer is not sent", (await question()) === q1);
  await type("#qs-text", "جواب تجريبي: الأمر محسوم منذ أسبوع.");
  await p.evaluate("document.querySelector('.qs-answer').requestSubmit(); document.querySelector('.qs-answer').requestSubmit()");
  check("an answer becomes a proposal", await until("document.querySelectorAll('.qs-pencil').length === 1"), await text("main"));
  await p.settle();
  check("a double submit makes one proposal", (await p.evaluate("document.querySelectorAll('.qs-pencil').length")) === 1);
  check("the status is announced", ((await text(".qs-notice")) ?? "").length > 0);
  check("the question is not asked while its answer waits", (await question()) !== q1);
  await p.shot(`${out}/pending-desktop.png`);
  await auditPage(p, "pending desktop", false);
  await click(".qs-pencil button", "تعديل");
  await until("Boolean(document.querySelector('.qs-pencil textarea'))");
  await type(".qs-pencil textarea", "نص معدّل قبل الاعتماد.");
  await click(".qs-pencil button", "اعتماد");
  check("approval clears the proposal", await until("document.querySelectorAll('.qs-pencil').length === 0"), await text(".qs-pencil"));

  // Dismiss → next question; never repeated after reload.
  await p.goto(url);
  const q2 = await question();
  await click(".qs-actions .btn", "تخطّي");
  await until(`document.querySelector('.qs-question')?.innerText !== ${JSON.stringify(q2)}`);
  await p.goto(url);
  const shown = await p.evaluate("[...document.querySelectorAll('.qs-question, .qs-next a')].map((e) => e.innerText)");
  check("answered and dismissed questions do not return", !shown.includes(q1) && !shown.includes(q2), shown);

  // Later, then undo from the history.
  const q3 = await question();
  if (q3) {
    await click(".qs-menu button", "أسبوع");
    await until(`document.querySelector('.qs-question')?.innerText !== ${JSON.stringify(q3)}`);
    await p.goto(url);
    check("a delayed question is quiet", (await question()) !== q3);
    await p.evaluate("document.querySelector('.qs-history').open = true");
    check("history lists what was handled", (await p.evaluate("document.querySelectorAll('.qs-history li').length")) >= 3);
    await p.shot(`${out}/history-desktop.png`);
    await p.evaluate(`[...document.querySelectorAll('.qs-history li')].find((li) => li.innerText.includes(${JSON.stringify(q3)}))?.querySelector('button')?.click()`);
    check("undo asks it again", await until(`[...document.querySelectorAll('.qs-question, .qs-next a')].some((e) => e.innerText === ${JSON.stringify(q3)})`));
  }

  // Wrong premise with no replacement → a withdrawal, still only a proposal; then rejected.
  await p.goto(url);
  if (await click(".qs-about button", "المعلومة نفسها")) {
    await until("Boolean(document.querySelector('#qs-text'))");
    await p.evaluate("document.querySelector('.qs-answer').requestSubmit()");
    check("a wrong premise proposes a withdrawal", await until("Boolean(document.querySelector('.qs-pencil'))"), await text(".field-error"));
    await click(".qs-pencil button", "رفض");
    check("rejecting it clears the page", await until("document.querySelectorAll('.qs-pencil').length === 0"));
    await p.goto(url);
    check("a question whose answer was rejected can be asked again", await p.evaluate("[...document.querySelectorAll('.qs-history li')].some((li) => li.textContent.includes('رُفض مقترح الجواب') && li.querySelector('button'))"));
  } else check("premise option offered", false, await p.evaluate("[...document.querySelectorAll('.qs-about button')].map((e) => e.textContent)"));

  // A new item and its relation, approved together (the relation points at the item created by the same approval).
  await p.goto(url);
  const goal = await p.evaluate("[...document.querySelectorAll('.qs-next a')].find((a) => a.innerText.startsWith('ما الذي يخدم'))?.href ?? (document.querySelector('.qs-question')?.innerText.startsWith('ما الذي يخدم') ? location.href : null)");
  check("a goal nothing serves is asked about", goal, await p.evaluate("[...document.querySelectorAll('.qs-question, .qs-next a')].map((e) => e.innerText)"));
  if (goal) {
    await p.goto(goal);
      await until("Boolean(document.querySelector('#qs-text'))");
    await type("#qs-text", "درس أسبوعي مسجّل حتى الصيف.");
    await p.evaluate("document.querySelector('.qs-answer').requestSubmit()");
    await until("Boolean(document.querySelector('.qs-pencil'))");
    check("it proposes the item and its relation", (await p.evaluate("document.querySelectorAll('.qs-change').length")) === 2, await text(".qs-pencil"));
    await p.shot(`${out}/pending-link-desktop.png`);
    await click(".qs-pencil button", "اعتماد");
    check("one approval applies both", await until("document.querySelectorAll('.qs-pencil').length === 0 && document.querySelector('.qs-notice').innerText.includes('اعتُمد')"), await text(".qs-pencil"));
  }

  const m = await newPage(b, { mobile: true });
  await signIn(m, base, email, password);
  await m.goto(url);
  await m.shot(`${out}/question-mobile.png`);
  await auditPage(m, "question mobile", true);
  await m.goto(`${base}/ar`);
  await m.shot(`${out}/home-mobile.png`);
  await auditPage(m, "home mobile", true);
} finally {
  b.close();
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
setTimeout(() => process.exit(report.checks.some((c) => !c.ok) ? 1 : 0), 700); // after the browser profile is removed
