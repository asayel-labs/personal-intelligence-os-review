// AI features on real data (test account A, real OpenAI via the environment proxy, real Supabase):
//  1. Inbox: paste → embeddings → extraction → one review batch → "approve selected" → memories with evidence
//  2. Conflict detection on write: a contradicting memory created through the form is flagged (never resolved)
//  3. Assistant: answer with typed claims + verified quotes + support check; abstention on an unanswerable question
// Everything created is deleted at the end. Needs: npm run build && npm run start:sandbox (NODE_USE_ENV_PROXY=1).
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const idle = (p, t = 120000) => p.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: t });
(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  const t0 = Date.now();
  try {
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });

    // 1. Inbox extraction → review → approve
    await p.goto('http://localhost:3100/ar/inbox');
    const note = 'ملاحظات اجتماع ١٥ سبتمبر ٢٠٢٦.\nقررنا استخدام Supabase بدل Firebase في مشروع التخرج لأن pgvector يدعم البحث الدلالي داخل Postgres.\nفيصل زميلي في المختبر يعرف pgvector جيداً وسيساعدني في بناء الفهرس.\nهدفي إطلاق ملف أعمالي قبل نهاية ديسمبر ٢٠٢٦.';
    await p.fill('#ibx-text', note); await p.fill('#ibx-title', 'اجتماع المشروع');
    let t = Date.now(); await p.click('.ibx-submit button[type=submit]'); await idle(p, 180000);
    const steps = await p.$$eval('.ibx-step', els => els.map(e => e.getAttribute('data-state')));
    console.log('inbox steps:', steps.join(','), `(${Math.round((Date.now() - t) / 1000)} s)`);
    const { data: batches } = await db.from('review_batches').select('id').eq('origin', 'inbox');
    const { data: props } = await db.from('proposals').select('id, type, status').eq('status', 'pending');
    const { data: ev } = await db.from('evidence').select('id, quote').not('subject_proposal_id', 'is', null);
    console.log('batches:', batches.length, '| pending proposals:', props.length, props.map(x => x.type).join(','), '| proposal evidence quotes:', ev.length);
    await p.goto(`http://localhost:3100/ar/inbox?batch=${batches[0].id}`); await p.waitForSelector('.ibx-review-actions button', { timeout: 30000 });
    await p.screenshot({ path: '/tmp/pios-e2e-review.png', fullPage: true });
    await p.click('.ibx-review-actions button.btn-solid'); await p.waitForFunction(() => (document.querySelector('.ibx-result')?.textContent ?? '').trim().length > 0, null, { timeout: 180000 });
    console.log('review result:', (await p.textContent('.ibx-result')).trim());
    const { data: approved } = await db.from('proposals').select('id, type, status').eq('status', 'approved').in('id', props.map(x => x.id));
    const { data: mems } = await db.from('memory_versions').select('id, title, origin, proposal_id').is('sys_to', null);
    const { data: memEv } = await db.from('evidence').select('id').not('subject_version_id', 'is', null);
    console.log('approved:', approved.length + '/' + props.length, approved.map(x => x.type).join(','), '| memories from inbox:', mems.filter(m => m.origin === 'inbox').length, '| evidence on memories:', memEv.length);

    // 2. Conflict detection on write
    const firebase = mems.find(m => /Supabase|التخرج|تقنية/.test(m.title || ''));
    await p.goto('http://localhost:3100/ar/memories/new');
    await p.selectOption('#mem-kind', 'project'); await p.fill('#mem-title', 'تقنية مشروع التخرج');
    await p.fill('#mem-content', 'نستخدم Firebase في مشروع التخرج للمصادقة وقاعدة البيانات، ولا نستخدم Supabase.');
    t = Date.now(); await p.click('form button[type=submit]'); await p.waitForURL(/\/ar\/memories\/[0-9a-f-]{36}/, { timeout: 90000 });
    const { data: conflicts } = await db.from('conflicts').select('id, relation, status, detected_by, explanation');
    console.log('conflict detection:', conflicts.map(c => `${c.relation}/${c.status}/${c.detected_by}`).join(' ') || 'none', `(${Math.round((Date.now() - t) / 1000)} s)`, '| related candidate existed:', !!firebase);

    // 3. Assistant: answer + abstention
    await p.goto('http://localhost:3100/ar'); await p.waitForLoadState('networkidle'); await p.keyboard.press('Control+k'); await p.waitForSelector('#assistant-q');
    await p.fill('#assistant-q', 'من يستطيع مساعدتي في pgvector، ولماذا اخترنا Supabase؟');
    t = Date.now(); await p.click('.assistant-form button[type=submit]');
    await p.waitForSelector('.assistant-result .answer, .assistant-result .field-error, .assistant-result .claim', { timeout: 120000 });
    const claims = await p.$$eval('.answer [data-kind]', els => els.map(e => e.getAttribute('data-kind')));
    const chips = await p.$$eval('.cite-num', els => els.map(e => e.getAttribute('data-ok') ?? '1'));
    console.log('assistant claims:', claims.join(','), '| citation chips ok:', chips.filter(x => x === '1').length + '/' + chips.length, `(${Math.round((Date.now() - t) / 1000)} s)`);
    if (chips.length) { await p.click('.cite-num'); await p.waitForSelector('.source-card'); console.log('source card:', (await p.textContent('.source-card')).replace(/\s+/g, ' ').slice(0, 160)); }
    await p.screenshot({ path: '/tmp/pios-e2e-assistant.png', fullPage: false });
    const { data: msgs } = await db.from('messages').select('id, role'); const { data: msgEv } = await db.from('evidence').select('id').not('subject_message_id', 'is', null);
    console.log('persisted messages:', msgs.length, '| evidence rows on answer:', msgEv.length);
    await p.fill('#assistant-q', 'ما هو رقم جواز سفري؟');
    await p.click('.assistant-form button[type=submit]'); await p.waitForTimeout(1000); await idle(p, 120000); await p.waitForTimeout(1000);
    console.log('abstention:', await p.$$eval('.assistant-result [data-kind]', els => els.map(e => e.getAttribute('data-kind')).join(',')));
    const { data: usage } = await db.from('usage_events').select('kind, model, tokens_in, tokens_out');
    const byKind = {}; for (const u of usage) { const k = `${u.kind}:${u.model}`; byKind[k] = (byKind[k] || 0) + 1; }
    console.log('usage events:', JSON.stringify(byKind));
    console.log('page errors:', errors, `| total ${Math.round((Date.now() - t0) / 1000)} s`);
  } finally {
    const { data: m } = await db.from('memories').select('id'); for (const x of m ?? []) await db.rpc('delete_memory', { p_memory_id: x.id });
    const { data: s } = await db.from('sources').select('id'); for (const x of s ?? []) await db.rpc('delete_source', { p_source_id: x.id });
    const { data: bs } = await db.from('review_batches').select('id'); for (const x of bs ?? []) await db.from('review_batches').delete().eq('id', x.id);
    const { data: cv } = await db.from('conversations').select('id'); for (const x of cv ?? []) await db.from('conversations').delete().eq('id', x.id);
    const left = await Promise.all(['memories', 'sources', 'conversations', 'review_batches'].map(async tb => `${tb}=${(await db.from(tb).select('id')).data.length}`));
    console.log('after cleanup:', left.join(' '));
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
