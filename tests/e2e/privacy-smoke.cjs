// Per-item AI privacy through the real app, with the mock provider (tests/e2e/mock-openai.cjs):
// no request reaches OpenAI and nothing is billed. Synthetic data only, test account A (emptied at the end).
//
//   1. Import a synthetic knowledge pack (0 model calls): one private-to-be item, two allowed items, a link
//      from the private item whose reason is private too. All share words, so every search finds them.
//   2. Mark the item private with the toggle on its page.
//   3. Drive every AI path: indexing, assistant, council (light), Dream, conflict judge on write,
//      extraction from a new note, and a change to the private item itself.
//   4. Read every request body the app built for the provider: none may contain private text; allowed text
//      must be there (proof the paths ran). The private item stays visible, searchable and unembedded.
//
// Needs: npm run build, then (from the repo root)
//   PIOS_MOCK_CAPTURE=/tmp/pios-mock.jsonl NODE_OPTIONS="--require ./tests/e2e/mock-openai.cjs" \
//   PIOS_AI_MODE=openai OPENAI_API_KEY=mock-not-a-real-key NODE_USE_ENV_PROXY=1 npx next start -p 3100
// then: PIOS_MOCK_CAPTURE=/tmp/pios-mock.jsonl node tests/e2e/privacy-smoke.cjs
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs'); const os = require('os'); const path = require('path');
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const CAPTURE = process.env.PIOS_MOCK_CAPTURE;
// CONTROL=1: the same run without marking the item private. Its text must then reach the provider,
// which shows the paths above really carry it and that this test would see a leak.
const CONTROL = process.env.CONTROL === '1';
const BASE = 'http://localhost:3100';
const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) process.exitCode = 1; };

const PRIVATE_TITLE = 'ملف ليلى الصحي التجريبي';
const PRIVATE = 'PRIVMARK ليلى تتابع علاجاً تجريبياً للأرق في عيادة النوم كل خميس، وهي معلومة خاصة لا تُرسل لأي نموذج.';
const PRIVATE_LINK = 'PRIVLINK علاج الأرق يؤخر عمل ليلى على الخريطة كل خميس';
const PRIVATE_CHANGE = 'PRIVMARK2 ليلى أنهت علاج الأرق التجريبي في عيادة النوم وانتقلت إلى متابعة شهرية كل خميس.';
const ALLOWED = 'ALLOWMARK ليلى تبني مشروع الخريطة الورقية للأحياء القديمة وتعمل عليه كل خميس مع فريق صغير.';
const ALLOWED_GOAL = 'ALLOWMARK2 هدف ليلى إطلاق مشروع الخريطة الورقية قبل نهاية الربيع والعمل عليه كل خميس.';
const PRIVATE_NEEDLES = ['PRIVMARK', 'PRIVLINK', PRIVATE_TITLE, 'عيادة النوم', 'للأرق'];

const pack = {
  format: 'pios-knowledge-pack', version: 1, title: `حزمة خصوصية ${Date.now()}`, status: 'approved',
  approved_at: '2026-12-01', information_date: '2026-12-01',
  sources: [{ ref: 'q', title: 'ملاحظات تجريبية', kind: 'questionnaire' }],
  items: [
    { ref: 'p', kind: 'goal', title: PRIVATE_TITLE, content: PRIVATE, sources: ['q'] },
    { ref: 'a', kind: 'project', title: 'مشروع الخريطة الورقية', content: ALLOWED, sources: ['q'] },
    { ref: 'g', kind: 'goal', title: 'إطلاق الخريطة', content: ALLOWED_GOAL, sources: ['q'] },
  ],
  links: [{ from: 'p', to: 'a', relation: 'relates_to', reason: PRIVATE_LINK }, { from: 'a', to: 'g', relation: 'advances_goal', reason: 'المشروع يخدم الهدف' }],
  tensions: [],
};

const requests = () => fs.readFileSync(CAPTURE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.url);

(async () => {
  if (!CAPTURE || !fs.existsSync(CAPTURE) || !fs.readFileSync(CAPTURE, 'utf8').includes('"loaded":true')) throw new Error('the app server is not running with the mock provider');
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const { count: before } = await db.from('memories').select('id', { count: 'exact', head: true });
  if (before) throw new Error(`test account A must start empty (has ${before} memories)`);
  const start = requests().length;
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pios-priv-')), 'pack.json'); fs.writeFileSync(f, JSON.stringify(pack));
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const step = (name) => { const n = requests().length; console.log(`  · ${name}: ${n - step.last} provider request(s)`); step.last = n; };
  step.last = start;
  try {
    await p.goto(`${BASE}/ar/sign-in`); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL((u) => u.pathname === '/ar', { timeout: 20000 });

    // 1. Pack import (no model call).
    await p.goto(`${BASE}/ar/inbox`);
    const box = p.locator('details.ibx-import', { hasText: 'استيراد معلومات راجعتها' });
    await box.locator('summary').click(); await box.locator('input[type=file]').setInputFiles(f);
    await box.locator('.ibx-pack').waitFor({ timeout: 10000 }); await box.locator('.ibx-submit button').click();
    await box.locator('.ibx-import-status:has-text("أُنشئ")').waitFor({ timeout: 90000 });
    step('pack import');
    const { data: vers } = await db.from('memory_versions').select('id, memory_id, title').is('sys_to', null);
    const priv = vers.find((v) => v.title === PRIVATE_TITLE);
    const allowed = vers.find((v) => v.title === 'مشروع الخريطة الورقية');

    // 2. Mark private from the memory page (the toggle, as the owner would).
    await p.goto(`${BASE}/ar/memories/${priv.memory_id}`);
    if (!CONTROL) {
      await p.click('form.mem-ai button[type=submit]');
      await p.waitForSelector('form.mem-ai[data-private]', { timeout: 20000 });
      await p.screenshot({ path: '/tmp/pios-e2e-private-toggle.png' });
    }
    const { data: m } = await db.from('memories').select('ai_access').eq('id', priv.memory_id).single();
    assert(m.ai_access === (CONTROL ? 'allowed' : 'private'), `ai_access = ${m.ai_access}`);
    const { count: vcount } = await db.from('memory_versions').select('id', { count: 'exact', head: true }).eq('memory_id', priv.memory_id);
    assert(vcount === 1, 'the setting wrote no version (history untouched)');

    // 3a. Indexing (Settings).
    await p.goto(`${BASE}/ar/settings`); await p.waitForSelector('#set-maint');
    await p.locator('section[aria-labelledby=set-maint] button', { hasText: 'جهّزها الآن' }).click();
    await p.waitForSelector('section[aria-labelledby=set-maint] [role=status]', { timeout: 120000 }); await p.waitForTimeout(1500);
    step('indexing');

    // 3b. Assistant.
    await p.goto(`${BASE}/ar`); await p.waitForLoadState('networkidle'); await p.keyboard.press('Control+k'); await p.waitForSelector('#assistant-q');
    await p.fill('#assistant-q', 'ماذا تفعل ليلى كل خميس، وما علاقة ذلك بمشروع الخريطة؟');
    await p.click('.assistant-form button[type=submit]');
    await p.waitForFunction(() => !document.querySelector('.assistant-form [aria-busy="true"], .assistant-form button[disabled]'), null, { timeout: 120000 }).catch(() => {});
    await p.waitForTimeout(3000);
    step('assistant');

    // 3c. Council, light (the default).
    await p.goto(`${BASE}/ar/council`);
    await p.fill('#council-q', 'هل تركز ليلى كل خميس على مشروع الخريطة أم على علاج الأرق؟');
    await p.click('.council-ask button[type=submit]');
    await p.waitForURL(/\/ar\/council\/[0-9a-f-]{36}/, { timeout: 60000 });
    for (let i = 0; i < 12; i++) {
      await p.waitForTimeout(5000);
      const btn = await p.$('.cr-runner-bar button.btn-solid:not([disabled])'); if (btn) await btn.click();
      const { data: s } = await db.from('council_sessions').select('status').order('created_at', { ascending: false }).limit(1);
      if (s?.[0] && s[0].status !== 'running') break;
    }
    step('council');

    // 3d. Dream.
    await p.goto(`${BASE}/ar`); const dreamBtn = await p.$('.dream-start button[type=submit]');
    if (dreamBtn) {
      await dreamBtn.click();
      for (let i = 0; i < 12; i++) {
        await p.waitForTimeout(5000);
        const btn = await p.$('.dr-runner-bar button.btn-solid:not([disabled])'); if (btn) await btn.click();
        const { data: r } = await db.from('dream_runs').select('status').order('created_at', { ascending: false }).limit(1);
        if (r?.[0] && r[0].status !== 'running') break;
      }
    } else assert(false, 'dream start button found');
    step('dream');

    // 3e. Conflict judge on write (new allowed memory; the private one is a keyword candidate).
    await p.goto(`${BASE}/ar/memories/new`);
    await p.selectOption('#mem-kind', 'decision'); await p.fill('#mem-title', 'قرار خميس الخريطة');
    await p.fill('#mem-content', 'ALLOWMARK3 قررت ليلى ألا تعمل على مشروع الخريطة الورقية يوم الخميس هذا الشهر.');
    await p.click('form:has(#mem-title) button[type=submit]'); await p.waitForURL(/\/ar\/memories\/[0-9a-f-]{36}/, { timeout: 90000 });
    step('conflict judge on write');

    // 3f. Extraction from a new note (existing titles are offered to the model as link targets).
    await p.goto(`${BASE}/ar/inbox`);
    await p.evaluate(() => document.querySelector('details.ibx-add')?.setAttribute('open', '')); // folded once proposals wait (EE9)
    await p.fill('#ibx-text', 'ALLOWMARK4 ملاحظة: ليلى ستعرض مشروع الخريطة الورقية يوم الخميس القادم على فريق الحي.');
    await p.fill('#ibx-title', 'ملاحظة الخميس'); await p.click('form:has(#ibx-text) .ibx-submit button[type=submit]');
    await p.waitForFunction(() => { const b = document.querySelector('form:has(#ibx-text) .ibx-submit button'); return b && !b.disabled; }, null, { timeout: 180000 }); await p.waitForTimeout(1500);
    step('extraction');

    // 3g. A change to the private memory itself: no embedding, no conflict judge.
    await p.goto(`${BASE}/ar/memories/${priv.memory_id}`);
    await p.click('.mem-change-fold > summary'); // the change form is folded (DD4)
    const form = p.locator('section[aria-labelledby=mem-change-sec] form');
    await form.locator('textarea[name=content]').fill(PRIVATE_CHANGE);
    await form.locator('input[name=reason]').fill('تحديث تجريبي');
    await form.locator('button[type=submit]').click();
    await p.waitForFunction(() => document.querySelector('section[aria-labelledby=mem-change-sec] .mem-form-status p, section[aria-labelledby=mem-change-sec] .field-error:not(:empty)'), null, { timeout: 60000 }).catch(() => {});
    console.log('  change form says:', (await form.locator('.mem-form-status, .field-error').allInnerTexts()).filter(Boolean).join(' | ').slice(0, 300));
    step('change to the private memory');

    // 4. What the provider would have received.
    const sent = requests().slice(start);
    const bodies = sent.map((r) => r.body);
    const leaks = PRIVATE_NEEDLES.filter((n) => bodies.some((b) => b.includes(n) || b.includes(JSON.stringify(n).slice(1, -1))));
    const llm = sent.filter((r) => r.url.endsWith('/responses')); const emb = sent.filter((r) => r.url.endsWith('/embeddings'));
    console.log(`captured: ${sent.length} requests (${llm.length} model, ${emb.length} embedding)`);
    assert(sent.length > 0 && llm.length > 0 && emb.length > 0, 'model and embedding paths reached the (mock) provider');
    if (CONTROL) {
      assert(leaks.length >= 3, `control: the unmarked item's text reached the provider (${leaks.join(', ')})`);
      return;
    }
    assert(leaks.length === 0, `no private text in any request body${leaks.length ? ` — leaked: ${leaks.join(', ')}` : ''}`);
    assert(bodies.some((b) => b.includes('ALLOWMARK')), 'allowed text was sent (the paths really ran)');
    assert(llm.every((r) => JSON.parse(r.body).store === false), 'every model request has store: false');

    // The private item stays the owner's knowledge.
    const { data: pv } = await db.from('memory_versions').select('id, content, embedding, sys_to').eq('memory_id', priv.memory_id).order('version_no');
    // record_change appends a 'carry' copy of the old content for its earlier valid period, then the new version.
    assert(pv.length === 3 && pv.some((v) => v.content === PRIVATE) && pv.some((v) => v.content === PRIVATE_CHANGE), `private memory: history kept (create + carry + update) — got ${pv.length} versions`);
    assert(pv.every((v) => v.embedding === null), `private memory: no version embedded — embedded ${pv.filter((v) => v.embedding !== null).length}`);
    const { data: hits } = await db.rpc('search_knowledge', { p_query: 'PRIVMARK2', p_limit: 5 });
    assert((hits ?? []).some((h) => h.memory_id === priv.memory_id), 'private memory is still found by keyword search');
    await p.goto(`${BASE}/ar/memories/${priv.memory_id}`);
    assert((await p.content()).includes('PRIVMARK2'), 'private memory is still shown on its page');
    const { data: allowedEmb } = await db.from('memory_versions').select('embedding').eq('id', allowed.id).single();
    assert(allowedEmb.embedding !== null, 'allowed memory was embedded');
    const { data: usage } = await db.from('usage_events').select('tokens_in, tokens_out').gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString());
    assert((usage ?? []).every((u) => u.tokens_in === 0 && u.tokens_out === 0), `no real provider call: ${usage?.length ?? 0} usage rows, all 0 tokens`);
    assert(errors.length === 0, `no page errors${errors.length ? `: ${errors[0]}` : ''}`);
  } finally {
    // Test account A is a synthetic test account; leave it empty, as other smokes do.
    const { data: mm } = await db.from('memories').select('id'); for (const x of mm ?? []) await db.rpc('delete_memory', { p_memory_id: x.id });
    const { data: ss } = await db.from('sources').select('id'); for (const x of ss ?? []) await db.rpc('delete_source', { p_source_id: x.id });
    const { data: cs } = await db.from('council_sessions').select('id'); for (const x of cs ?? []) await db.rpc('delete_council_session', { p_session_id: x.id });
    const { data: bs } = await db.from('review_batches').select('id'); for (const x of bs ?? []) await db.from('review_batches').delete().eq('id', x.id);
    const { data: cv } = await db.from('conversations').select('id'); for (const x of cv ?? []) await db.from('conversations').delete().eq('id', x.id);
    const { data: dr } = await db.from('dream_runs').select('id'); for (const x of dr ?? []) await db.from('dream_runs').delete().eq('id', x.id);
    const { count } = await db.from('memories').select('id', { count: 'exact', head: true });
    console.log('cleanup: memories left', count);
    await b.close();
  }
})().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; });
