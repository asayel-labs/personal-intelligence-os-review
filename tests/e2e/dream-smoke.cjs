// Dream Mode, live (synthetic test account B seeded with the demo fixture; real OpenAI + Supabase):
// run 1 → no memory_versions / memory_links written: , findings, one review batch; reject all;
// run 2 → no rejected pair proposed again: . Restores B with reset_demo at the end.
// Needs: npm run build && npm run start:sandbox; PIOS_TEST_EMAIL_B must be a demo-flagged account.
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const pairKey = (p) => { const x = p.payload || {}; const a = x.keep_memory_id || x.from_memory_id, b = x.merge_memory_id || x.to_memory_id; return `${p.type}:${[a, b].sort().join('|')}`; };
(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_B, password: env.PIOS_TEST_PASSWORD });
  const count = async (t) => (await db.from(t).select('id', { count: 'exact', head: true })).count;
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  const runOnce = async (label) => {
    await p.goto('http://localhost:3100/ar'); await p.click('.dream-start button[type=submit]');
    await p.waitForURL(/\/ar\/dream/, { timeout: 30000 });
    const t = Date.now(); let run;
    for (let i = 0; i < 80; i++) {
      await p.waitForTimeout(4000);
      ({ data: [run] } = await db.from('dream_runs').select('id, status, stats, tokens_used').order('created_at', { ascending: false }).limit(1));
      if (run && run.status !== 'running') break;
      if (i % 5 === 4) { const btn = await p.$('.dr-runner-bar button.btn-solid:not([disabled])'); if (btn) await btn.click(); }
    }
    console.log(`${label}:`, run.status, `| tokens ${run.tokens_used} | ${Math.round((Date.now() - t) / 1000)} s | steps`, JSON.stringify(Object.fromEntries(Object.entries(run.stats.steps ?? {}).map(([k, v]) => [k, v.status ?? v]))));
    return run;
  };
  try {
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_B); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    const before = { versions: await count('memory_versions'), links: await count('memory_links') };
    const run1 = await runOnce('run 1');
    const after = { versions: await count('memory_versions'), links: await count('memory_links') };
    console.log('no knowledge writes: ', before.versions === after.versions && before.links === after.links, JSON.stringify({ before, after }));
    const batchId = run1.stats.batch_id;
    const { data: props1 } = batchId ? await db.from('proposals').select('id, type, origin, status, payload').eq('batch_id', batchId) : { data: [] };
    const { data: dconf } = await db.from('conflicts').select('id').eq('detected_by', 'dream');
    console.log('run 1 proposals:', props1.map(x => `${x.type}/${x.origin}`).join(', ') || 'none', '| dream conflicts:', dconf.length);
    await p.screenshot({ path: '/tmp/pios-e2e-dream.png', fullPage: true });
    if (props1.length) { const { error } = await db.rpc('reject_batch', { p_batch_id: batchId }); console.log('rejected run-1 batch:', !error); }
    const run2 = await runOnce('run 2');
    const { data: props2 } = run2.stats.batch_id ? await db.from('proposals').select('id, type, payload').eq('batch_id', run2.stats.batch_id) : { data: [] };
    const k1 = new Set(props1.map(pairKey)); const repeats = props2.filter(x => k1.has(pairKey(x)));
    console.log('no rejected pair re-proposed: ', repeats.length === 0, `| run-2 proposals: ${props2.length}`);
    console.log('page errors:', errors);
  } finally {
    const { data, error } = await db.rpc('reset_demo'); console.log('reset_demo:', error ? error.code : JSON.stringify(data.seeded.memories));
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
