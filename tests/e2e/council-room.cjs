// The Council Room against the real app with the mock provider (tests/e2e/mock-openai.cjs): no request
// reaches OpenAI and nothing is billed. Synthetic account A only; its sessions are deleted at the end.
//
//   1. Full council whose chair returns 11 claims (MOCKFAIL_ALWAYS): the room shows working seats while
//      steps run, then a failed synthesis — 9 results kept, nothing unverified shown, no resume (10/10).
//   2. Light council whose chair fails once (MOCKFAIL_ONCE_<id>): resume runs only the failed step (5 calls),
//      the synthesis appears, and the decision is offered.
//
// Needs: npm run build, then (repo root)
//   PIOS_MOCK_CAPTURE=/tmp/pios-mock.jsonl PIOS_MOCK_DELAY_MS=1500 NODE_OPTIONS="--require ./tests/e2e/mock-openai.cjs" \
//   PIOS_AI_MODE=openai OPENAI_API_KEY=mock-not-a-real-key NODE_USE_ENV_PROXY=1 npx next start -p 3100
// then: node tests/e2e/council-room.cjs [screenshot-dir]
// Each run spends ~15 mock calls of account A's hourly council ceiling (60): run it at most 3–4 times an hour.
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const BASE = 'http://localhost:3100';
const OUT = process.argv[2];
const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) process.exitCode = 1; };
const shot = async (p, name) => OUT && p.screenshot({ path: `${OUT}/${name}.png` });

(async () => {
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const turnsOf = async (id) => (await db.from('council_turns').select('step,advisor,content').eq('session_id', id)).data ?? [];
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  try {
    await p.goto(`${BASE}/ar/sign-in`); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL((u) => u.pathname === '/ar', { timeout: 30000 });

    // ── 1. Full council, chair always over the claim limit ──
    await p.goto(`${BASE}/ar/council`);
    await p.fill('#council-q', 'هل أنقل ورشة الخزف إلى الحي القديم هذا الربيع؟ MOCKFAIL_ALWAYS');
    await p.check('input[name=mode][value=full]');
    await p.click('.council-ask button[type=submit]');
    await p.waitForURL(/\/ar\/council\/[0-9a-f-]{36}/, { timeout: 60000 });
    const fullId = p.url().match(/council\/([0-9a-f-]{36})/)[1];
    await p.waitForSelector('.cr-plate[data-state=thinking]', { timeout: 60000 });
    assert(true, 'a seat is lit as working while its step runs');
    await p.waitForTimeout(600); await shot(p, 'council-running');
    await p.waitForSelector('.cr-failed', { timeout: 180000 });
    await p.waitForTimeout(2500);
    await shot(p, 'council-failed-full');
    const full = await turnsOf(fullId);
    assert(full.length === 10, `full: 10 calls stored (${full.length})`);
    assert(full.filter((t) => t.content?.status === 'ok').length === 9, 'full: the 9 completed results are kept');
    assert(await p.$('#cr-syn') === null, 'full: no unverified synthesis is shown');
    assert(await p.$('.cr-resume') === null, 'full: no resume at 10/10 calls (the bound is not raised)');
    assert(await p.$('.cr-failed .cr-restart') !== null, 'full: a new session with the same question is offered');
    assert((await p.$$('.cr-plate[data-state=done]')).length === 4, 'full: four advisors show a written view');
    assert(await p.$eval('.cr-plate-centre', (e) => e.dataset.centre) === 'failed', 'full: the centre paper is marked failed');
    await p.click('.cr-plate[data-state=done]'); await p.waitForSelector('#cr-drawer:not([hidden])');
    await p.waitForTimeout(1200); await shot(p, 'council-panel');
    assert(await p.$eval('#cr-drawer', (e) => e.contains(document.activeElement)), 'panel takes focus on open');
    await p.keyboard.press('Escape');
    assert(await p.$eval('#cr-drawer', (e) => e.hidden), 'Escape closes the panel');

    // ── 2. Light council, chair fails once → resume the failed step only ──
    await p.goto(`${BASE}/ar/council`);
    await p.fill('#council-q', 'هل أبدأ دورة الخط العربي المسائية في الشتاء؟ MOCKFAIL_ONCE_' + Date.now());
    await p.check('input[name=mode][value=light]');
    await p.click('.council-ask button[type=submit]');
    await p.waitForURL(/\/ar\/council\/[0-9a-f-]{36}/, { timeout: 60000 });
    const lightId = p.url().match(/council\/([0-9a-f-]{36})/)[1];
    await p.waitForSelector('.cr-failed', { timeout: 180000 });
    await p.waitForTimeout(2500); await shot(p, 'council-failed-light');
    // Scoped to the session room: after a client navigation the entry page's static plates may stay in the DOM, hidden.
    assert((await p.$$('.cr-room-stage .cr-plate')).length === 4, 'light: only the 3 real participants + the centre are shown');
    assert(await p.$('.cr-resume') !== null, 'light: resume is offered (4 used + 1 ≤ 10)');
    await p.click('.cr-resume button');
    await p.waitForSelector('#cr-syn', { timeout: 120000 });
    await p.waitForTimeout(2500); await shot(p, 'council-resumed-light');
    const light = await turnsOf(lightId);
    assert(light.length === 5, `light: exactly one extra call (${light.length})`);
    assert(light.filter((t) => t.step === 5).length === 2, 'light: only the chair step ran again');
    assert(await p.$('.cr-failed') === null, 'light: the failure panel is gone after a valid synthesis');
    assert(await p.$eval('.cr-plate-centre', (e) => e.dataset.centre) === 'synthesized', 'light: the centre paper is lit');
    assert(errors.length === 0, `no page errors (${errors.slice(0, 2).join(' | ')})`);
  } catch (e) {
    await shot(p, 'last-error'); throw e;
  } finally {
    await b.close();
    const { data: cs } = await db.from('council_sessions').select('id');
    for (const x of cs ?? []) await db.rpc('delete_council_session', { p_session_id: x.id });
    const { data: left } = await db.from('council_sessions').select('id');
    assert((left ?? []).length === 0, 'account A: test sessions deleted');
  }
})();
