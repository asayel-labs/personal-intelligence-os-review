// Memory Evolution smoke test on real data (test account A, through the UI): create a memory, record an update with a
// reason, check the timeline (v1 superseded, v2 current) and the version diff, time-travel to before the change,
// check the change feed, then delete the memory through its confirm dialog. Needs a production build on :3100.
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  try {
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    await p.goto('http://localhost:3100/ar/memories/new');
    await p.selectOption('#mem-kind', 'project'); await p.fill('#mem-title', 'تقنية مشروع التخرج');
    await p.fill('#mem-content', 'نستخدم Firebase للمصادقة وقاعدة البيانات.'); await p.fill('#mem-from', '2026-06-01');
    await p.click('form button[type=submit]'); await p.waitForURL(/\/ar\/memories\/[0-9a-f-]{36}/, { timeout: 30000 });
    const memoryId = p.url().match(/memories\/([0-9a-f-]{36})/)[1]; console.log('created memory page:', true);
    // Record an update (default change type in the form is expected to be "update")
    await p.click('.mem-change-fold > summary'); // the change form is folded until asked for
    await p.check('input[name=changeType][value=update]', { force: true });
    await p.fill('textarea[name=content]', 'انتقلنا إلى Supabase لأن pgvector يدعم البحث الدلالي.');
    await p.fill('input[name=validFrom]', '2026-09-01'); await p.fill('input[name=reason]', 'pgvector داخل Postgres');
    await p.click('#mem-change-sec button[type=submit], form:has(input[name=changeType]) button[type=submit]');
    await p.waitForFunction(() => document.body.innerText.includes('pgvector داخل Postgres'), null, { timeout: 30000 });
    const { data: hist } = await db.rpc('memory_history', { p_memory_id: memoryId });
    console.log('history:', hist.map(h => `v${h.version_no}:${h.change_type}:${h.sys_to ? 'superseded' : 'current'}`).join(' '));
    const text = await p.textContent('main');
    console.log('timeline shows reason:', text.includes('pgvector داخل Postgres'), '| diff present:', !!(await p.$('ins, del')));
    await p.screenshot({ path: '/tmp/pios-e2e-memory.png', fullPage: true });
    // Valid-time travel to August: should show Firebase (what was true then, as known now)
    await p.goto(`http://localhost:3100/ar/evolution/record?mode=valid&at=2026-08-15`); await p.waitForTimeout(3000);
    console.log('valid@2026-08-15 shows Firebase:', (await p.textContent('main')).includes('Firebase'));
    await p.goto('http://localhost:3100/ar/evolution/record'); await p.waitForTimeout(3000);
    console.log('feed shows update reason:', (await p.textContent('main')).includes('pgvector داخل Postgres'));
    await p.goto('http://localhost:3100/ar/evolution/conflicts'); await p.waitForTimeout(2000); console.log('conflicts page ok:', (await p.title()).length > 0);
    // Delete through the confirm dialog
    await p.goto(`http://localhost:3100/ar/memories/${memoryId}`); await p.waitForTimeout(3000); console.log('danger triggers:', await p.locator('section.mem-danger .mem-danger-trigger').count(), 'url', new URL(p.url()).pathname.slice(0,20), 'h1', (await p.textContent('h1'))?.slice(0,40));
    const delBtn = p.locator('section.mem-danger .mem-danger-trigger'); await delBtn.click();
    await p.waitForSelector('dialog[open]', { timeout: 10000 });
    const confirmBtn = p.locator('dialog[open] button[type=submit]').first(); await confirmBtn.click();
    await p.waitForTimeout(4000);
    const { data: left } = await db.from('memories').select('id').eq('id', memoryId); console.log('deleted through UI:', left.length === 0);
    console.log('page errors:', errors);
  } finally {
    const { data: rest } = await db.from('memories').select('id'); for (const m of rest ?? []) await db.rpc('delete_memory', { p_memory_id: m.id });
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
