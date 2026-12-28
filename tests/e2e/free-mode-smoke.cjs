// Free Mode: every AI feature shows its Arabic "unavailable" state, everything else keeps
// working, and no usage_events row is written. Test account A, synthetic text only. Run against a
// production build on :3100 started WITHOUT PIOS_AI_MODE (the default). Cleans up after itself.
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const BASE = 'http://localhost:3100';
const stamp = Date.now();
const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) process.exitCode = 1; };
const idle = (p, t = 60000) => p.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: t });
const text = async (p) => (await p.locator('main').innerText()).replace(/\s+/g, ' ');

(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const { data: u0 } = await db.from('usage_events').select('id').order('id', { ascending: false }).limit(1);
  const usageBefore = u0?.[0]?.id ?? 0;
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  let councilId = null;
  try {
    await p.goto(`${BASE}/ar/sign-in`); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });

    // Settings → AI & cost
    await p.goto(`${BASE}/ar/settings`); await p.waitForLoadState('networkidle');
    const s = await text(p);
    assert(s.includes('متوقف (مجاني)') && s.includes('لا يُرسل أي طلب مدفوع'), 'settings: mode is Free, no paid request');

    // Inbox: a pasted note is stored and chunked; extraction and semantic indexing say why they are off.
    await p.goto(`${BASE}/ar/inbox`);
    await p.fill('#ibx-text', `ملاحظة تجريبية للوضع المجاني ${stamp}: اجتماع المشروع يوم الأحد.`); await p.fill('#ibx-title', `وضع مجاني ${stamp}`);
    await p.click('.ibx-submit button[type=submit]'); await idle(p);
    await p.waitForFunction(() => /الذكاء الاصطناعي، وهو متوقف|الذكاء الاصطناعي متوقف/.test(document.querySelector('main')?.innerText ?? ''), null, { timeout: 30000 });
    const ib = await text(p);
    assert(ib.includes('الذكاء الاصطناعي متوقف: نحفظ المصادر ويمكن البحث فيها بالكلمات') || ib.includes('البحث بالمعنى يحتاج الذكاء الاصطناعي، وهو متوقف'), 'inbox: source stored, AI step explained');
    const { data: src } = await db.from('sources').select('id').eq('title', `وضع مجاني ${stamp}`);
    const { data: ch } = await db.from('source_chunks').select('id').in('source_id', (src ?? []).map(x => x.id));
    assert(src?.length === 1 && ch.length >= 1, `inbox: 1 source, ${ch.length} chunk(s) stored without AI`);

    // Assistant: no generated answer; the notice says so and shows matching evidence as is.
    await p.goto(`${BASE}/ar`); await p.waitForLoadState('networkidle'); await p.keyboard.press('Control+k'); await p.waitForSelector('#assistant-q');
    await p.fill('#assistant-q', `متى اجتماع المشروع ${stamp}؟`); await p.click('.assistant-form button[type=submit]');
    await p.waitForTimeout(800); await idle(p);
    const as = (await p.locator('body').innerText()).replace(/\s+/g, ' ');
    assert(as.includes('الذكاء الاصطناعي متوقف، لذلك نعرض المعلومات المطابقة من معرفتك كما هي، دون إجابة مكتوبة') && !(await p.$('.claims .claim')), 'assistant: Free Mode notice, no generated answer');
    // Search tab: keyword search still finds the stored note and says semantic search is off.
    await p.locator('.assistant-tab', { hasText: 'بحث' }).click();
    await p.waitForSelector('#assistant-s'); await p.fill('#assistant-s', `${stamp}`);
    await p.click('form[role=search] button[type=submit]');
    await p.waitForFunction(() => (document.querySelector('.assistant-result')?.textContent ?? '').trim().length > 0, null, { timeout: 30000 });
    const sr = (await p.locator('.assistant-result').innerText()).replace(/\s+/g, ' ');
    assert(sr.includes('البحث بالمعنى يحتاج الذكاء الاصطناعي، وهو متوقف') && sr.includes(`وضع مجاني ${stamp}`), `search: keyword hit for the note, semantic-off note shown (${sr.slice(0, 200)})`);
    await p.keyboard.press('Escape');

    // Council: the session is framed and kept; the runner explains that it needs AI.
    await p.goto(`${BASE}/ar/council`);
    await p.fill('#council-q', `سؤال تجريبي للوضع المجاني ${stamp}؟`); await p.click('.council-ask button[type=submit]');
    await p.waitForURL(/\/ar\/council\/[0-9a-f-]{36}/, { timeout: 30000 }); councilId = p.url().match(/council\/([0-9a-f-]{36})/)[1];
    await p.waitForLoadState('networkidle');
    assert((await text(p)).includes('المجلس يحتاج الذكاء الاصطناعي، وهو متوقف الآن'), 'council: needs-AI notice, session kept');

    // Dream: the page says which steps run without AI.
    await p.goto(`${BASE}/ar/dream`); await p.waitForLoadState('networkidle');
    assert((await text(p)).includes('الذكاء الاصطناعي متوقف، فتعمل خطوتان فقط: القرارات المعلّقة والفجوات'), 'dream: non-AI steps named, AI steps skipped');

    // Onboarding: reachable and skippable without AI.
    await p.goto(`${BASE}/ar/welcome`); await p.waitForSelector('#onb-step-title');
    assert(await p.locator('#onb-skip-all').count() === 1, 'onboarding: renders, skip-all available');
    await p.screenshot({ path: '/tmp/pios-e2e-free-onboarding.png', fullPage: true });

    // Conflicts: manual flagging remains; automatic detection explained.
    await p.goto(`${BASE}/ar/evolution/conflicts`); await p.waitForLoadState('networkidle');
    assert((await text(p)).includes('الذكاء الاصطناعي متوقف، فلا نبحث عن التعارضات تلقائيًا'), 'conflicts: automatic detection off, manual flagging named');

    const { data: u1 } = await db.from('usage_events').select('id').gt('id', usageBefore);
    assert((u1 ?? []).length === 0, 'zero usage_events rows');
    assert(errors.length === 0, `page errors: ${errors.length}`);
  } finally {
    const { data: rest } = await db.from('sources').select('id').like('title', 'وضع مجاني %');
    for (const x of rest ?? []) await db.rpc('delete_source', { p_source_id: x.id });
    if (councilId) {
      // Delete through the UI (the RPC is server-only); the sign-in is fresh, so no re-auth prompt.
      try {
        await p.goto(`${BASE}/ar/council/${councilId}`); await p.click('section.cr-danger .mem-danger-trigger');
        await p.waitForSelector('dialog[open]', { timeout: 10000 }); await p.locator('dialog[open] button[type=submit]').first().click();
        await p.waitForURL(u => !u.pathname.includes(councilId), { timeout: 20000 });
      } catch { /* reported below */ }
      const { data: left } = await db.from('council_sessions').select('id').eq('id', councilId);
      console.log(left?.length ? 'FAIL council test session not deleted' : 'ok   council test session deleted');
      if (left?.length) process.exitCode = 1;
    }
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
