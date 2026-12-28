// Dream scene bound to a real run: on synthetic account B with the mock AI provider (no tokens, no cost),
// start one Dream, check the stage breathes only while a step is in flight, then after the run that every pending
// proposal is a dashed "proposed" thread and, once the person approves one, it turns into an "approved" thread.
// Restores B with reset_demo at the end. Needs a production build on :3100 started with the mock preloaded.
// Usage: node tests/e2e/dream-scene.cjs <screenshot dir>
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const OUT = process.argv[2] || '/tmp/pios-dream-scene'; fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_B, password: env.PIOS_TEST_PASSWORD });
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  const tones = () => p.$$eval('.dr-thread', (t) => t.map((x) => x.dataset.tone));
  try {
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_B); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    await p.goto('http://localhost:3100/ar/dream'); await p.click('.dr-start button[type=submit]');
    await p.waitForURL(/\/ar\/dream\?run=/, { timeout: 30000 });
    const busy = await p.waitForSelector('.dr-stage[data-busy="1"]', { timeout: 30000 }).then(() => true, () => false);
    console.log('stage breathes while a step runs:', busy);
    if (busy) await p.screenshot({ path: `${OUT}/run-busy.png` });
    let run;
    for (let i = 0; i < 60; i++) {
      await p.waitForTimeout(3000);
      ({ data: [run] } = await db.from('dream_runs').select('id, status, stats').order('created_at', { ascending: false }).limit(1));
      if (run && run.status !== 'running') break;
      if (i % 5 === 4) { const btn = await p.$('.dr-runner-bar button.btn-solid:not([disabled])'); if (btn) await btn.click(); }
    }
    console.log('run:', run.status);
    await p.goto(`http://localhost:3100/ar/dream?run=${run.id}`); await p.waitForSelector('.dr-scene'); await p.waitForTimeout(1000);
    console.log('stage still after the run:', !(await p.$('.dr-stage[data-busy="1"]')));
    const { data: props } = run.stats.batch_id ? await db.from('proposals').select('id, type, status').eq('batch_id', run.stats.batch_id) : { data: [] };
    const pending = props.filter((x) => x.status === 'pending' && (x.type === 'link' || x.type === 'merge'));
    const t1 = await tones();
    console.log('pending link/merge proposals:', pending.length, '| proposed threads:', t1.filter((t) => t === 'proposed').length, '| approved:', t1.filter((t) => t === 'approved').length, '| conflict:', t1.filter((t) => t === 'conflict').length);
    await p.screenshot({ path: `${OUT}/run-done.png`, fullPage: true });
    if (pending.length) {
      const { error } = await db.rpc('approve_proposal', { p_proposal_id: pending[0].id });
      console.log('approved one proposal as the person:', !error);
      await p.reload(); await p.waitForSelector('.dr-scene'); await p.waitForTimeout(1000);
      const t2 = await tones();
      console.log('after approval — proposed:', t2.filter((t) => t === 'proposed').length, '| approved:', t2.filter((t) => t === 'approved').length);
      await p.screenshot({ path: `${OUT}/run-approved.png`, fullPage: true });
    }
    console.log('scene label:', await p.$eval('.dr-scene svg', (s) => s.getAttribute('aria-label')));
    console.log('page errors:', errors);
  } finally {
    const { data, error } = await db.rpc('reset_demo'); console.log('reset_demo:', error ? error.code : JSON.stringify(data.seeded.memories));
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
