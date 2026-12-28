// Batch ChatGPT import, test account A, synthetic export (fictional persona).
// 30 conversations (one with a secret, one with an e-mail) → both flagged and unselected by default →
// the owner opts the masked one in → batched import → 29 chat sources, secret masked, the e-mail one left out; a second run in a fresh browser context
// (no local progress) stores nothing new because the server reports the hashes as known; no model
// call. Cleans up. Needs a production build on :3100.
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs'); const os = require('os'); const path = require('path');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const stamp = Date.now();
const T0 = 1_717_000_000;
const KEY = 'sk-' + 'D'.repeat(24);
const conv = (i, text) => ({
  title: `محادثة تجريبية ${i}`, conversation_id: `c-${stamp}-${i}`, create_time: T0 + i, update_time: T0 + i + 60, current_node: 'u',
  mapping: { r: { id: 'r', parent: null, children: ['u'], message: null },
    u: { id: 'u', parent: 'r', children: [], message: { author: { role: 'user' }, create_time: T0 + i, content: { content_type: 'text', parts: [text] }, metadata: {} } } },
});
// Letters, not the 13 digits of the time: one time in ten those pass the card-number check and are held back, rightly.
const mark = stamp.toString(36);
const list = Array.from({ length: 28 }, (_, i) => conv(i, `رسالة تجريبية رقم ${i} — ${mark}`));
list.push(conv(28, `مفتاحي ${KEY} — ${mark}`));
list.push(conv(29, `بريدي noura@example.com — ${mark}`));
const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) process.exitCode = 1; };

(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const { data: u0 } = await db.from('usage_events').select('id').order('id', { ascending: false }).limit(1);
  const usageBefore = u0?.[0]?.id ?? 0;
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pios-chat-')), 'conversations.json'); fs.writeFileSync(f, JSON.stringify(list));
  const b = await chromium.launch();
  const errors = [];
  const run = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage(); // fresh storage each run
    p.on('pageerror', e => errors.push(String(e)));
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    await p.goto('http://localhost:3100/ar/inbox');
    await p.evaluate(() => document.querySelector('details.ibx-add')?.setAttribute('open', '')); // folded once sources or proposals exist
    const box = p.locator('details.ibx-import', { hasText: 'استيراد محادثات ChatGPT' });
    await box.locator('summary').click();
    await box.locator('input[type=file]').setInputFiles(f);
    await box.locator('.ibx-import-list li').first().waitFor({ timeout: 10000 });
    const start = box.locator('.ibx-submit button');
    const label = await start.innerText();
    // The conversation with a masked key is flagged and unselected by default; the owner opts it in.
    await box.locator('li', { hasText: 'محادثة تجريبية 28' }).locator('input[type=checkbox]').check();
    const t = Date.now();
    await start.click();
    await box.locator('.ibx-import-status:has-text("محفوظة")').waitFor({ timeout: 120000 });
    const status = await box.locator('.ibx-import-status').innerText();
    await p.close();
    return { label, status, ms: Date.now() - t };
  };
  try {
    const first = await run();
    assert(/\(28\)/.test(first.label), `default selection leaves both flagged conversations out: ${first.label}`);
    assert(/محفوظة 29 · موجودة مسبقاً 0 · تعذّرت 0/.test(first.status), `first run: ${first.status} (${first.ms} ms)`);
    const { data: srcs } = await db.from('sources').select('id, kind').like('title', 'ChatGPT · محادثة تجريبية %').gte('ingested_at', new Date(stamp - 60_000).toISOString());
    assert(srcs.length === 29 && srcs.every(s => s.kind === 'chat'), `29 chat sources (${srcs.length})`);
    const { data: ch } = await db.from('source_chunks').select('content').in('source_id', srcs.map(s => s.id));
    assert(!ch.some(c => c.content.includes(KEY)) && ch.some(c => c.content.includes('[secret removed]')), 'secret masked in stored text');

    const second = await run();
    assert(/محفوظة 0 · موجودة مسبقاً 29 · تعذّرت 0/.test(second.status), `resume from a fresh browser: ${second.status} (${second.ms} ms)`);
    const { data: srcs2 } = await db.from('sources').select('id').like('title', 'ChatGPT · محادثة تجريبية %');
    assert(srcs2.length === 29, 'no duplicates');
    const { data: u1 } = await db.from('usage_events').select('id').gt('id', usageBefore);
    assert((u1 ?? []).length === 0, 'zero usage_events rows (no model call, no embedding)');
    assert(errors.length === 0, `page errors: ${errors.length}`);
  } finally {
    const { data: rest } = await db.from('sources').select('id').like('title', 'ChatGPT · محادثة تجريبية %');
    for (const s of rest ?? []) await db.rpc('delete_source', { p_source_id: s.id });
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
