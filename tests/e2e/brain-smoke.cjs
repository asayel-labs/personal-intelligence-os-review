// Living Brain + search smoke test on real data: test account A creates 4 synthetic memories and 3 links via the API,
// checks the graph, inspector and ⌘K search in a browser, then deletes everything it created.
// Needs a running production build on :3100 (npx next start -p 3100).
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { error: se } = await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD }); if (se) throw se;
  const mk = async (kind, title, content, from) => (await db.rpc('create_memory', { p_kind: kind, p_title: title, p_content: content, p_valid_from: from })).data[0].memory_id;
  const ids = [];
  try {
    const proj = await mk('project', 'مشروع التخرج', 'بحث دلالي في المراجع العربية باستخدام Supabase وpgvector.', '2026-06-01');
    const skill = await mk('skill', 'pgvector', 'بحث متجهي داخل Postgres.', '2026-06-01');
    const person = await mk('person', 'فيصل (زميل)', 'يعرف pgvector جيداً وساعد في الفهرسة.', '2026-07-01');
    const goal = await mk('goal', 'إطلاق ملف الأعمال', 'إطلاق ملف الأعمال قبل نهاية ديسمبر.', '2026-08-01');
    ids.push(proj, skill, person, goal);
    for (const [f,t,r,why] of [[proj,skill,'requires_skill','البحث الدلالي يحتاج المتجهات'],[person,skill,'relates_to','فيصل يعرف pgvector'],[proj,goal,'advances_goal','المشروع جزء من ملف الأعمال']]) {
      const { error } = await db.rpc('create_link', { p_from: f, p_to: t, p_relation: r, p_reason: why }); if (error) throw error;
    }
    const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = []; p.on('pageerror', e => errors.push(String(e)));
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    await p.goto('http://localhost:3100/ar/brain'); await p.waitForTimeout(4000);
    console.log('svg nodes:', await p.$$eval('svg [data-node], svg g[role], svg [tabindex]', e => e.length));
    console.log('text has project:', (await p.textContent('main')).includes('مشروع التخرج'));
    await p.screenshot({ path: '/tmp/pios-e2e-brain.png' });
    // Labels are drawn above the map and let clicks through; the node itself is the button.
    const nodeBtn = await p.$('.brain-node[aria-label^="مشروع التخرج"]'); console.log('node found:', !!nodeBtn);
    if (nodeBtn) { await nodeBtn.click(); await p.waitForTimeout(2500); }
    console.log('labels overlapping:', await p.$$eval('.brain-labels text', (ts) => { const R = ts.map((t) => t.getBoundingClientRect()); let n = 0; for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) if (R[i].left < R[j].right - 1 && R[j].left < R[i].right - 1 && R[i].top < R[j].bottom - 1 && R[j].top < R[i].bottom - 1) n++; return n; }));
    await p.screenshot({ path: '/tmp/pios-e2e-brain-selected.png' });
    console.log('inspector shows link reason:', (await p.textContent('main')).includes('البحث الدلالي يحتاج المتجهات'));
    // Assistant search through the drawer
    await p.keyboard.press('Control+k'); await p.waitForTimeout(500);
    await p.click('role=tab[name="بحث"]'); await p.fill('#assistant-s', 'pgvector'); await p.click('form[role=search] button[type=submit]');
    await p.waitForSelector('.search-hits li', { timeout: 20000 });
    console.log('search hits:', await p.$$eval('.search-hits li', e => e.length));
    await p.screenshot({ path: '/tmp/pios-e2e-search.png' });
    console.log('page errors:', errors);
    await b.close();
  } finally {
    for (const id of ids) await db.rpc('delete_memory', { p_memory_id: id });
    const { data } = await db.from('memories').select('id'); console.log('remaining memories after cleanup:', data.length);
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
