// Knowledge Inbox smoke test on real data (test account A): paste → stored → chunked → embedded (real OpenAI via
// the environment's proxy) → extraction state; upload a .txt to private Storage; delete both sources with the
// confirm step and verify chunks, rows and Storage objects are gone. Needs a production build on :3100.
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs'); const os = require('os'); const path = require('path');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  try {
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    await p.goto('http://localhost:3100/ar/inbox');
    const note = `ملاحظة اجتماع ${Date.now()}\nقررنا في سبتمبر استخدام Supabase بدل Firebase لأن pgvector يدعم البحث الدلالي.\nفيصل يعرف pgvector وسيساعد في الفهرسة.`;
    await p.fill('#ibx-text', note); await p.fill('#ibx-title', 'ملاحظة اختبار');
    await p.click('.ibx-submit button[type=submit]');
    await p.waitForFunction(() => !document.querySelector('.ibx-progress[aria-busy="true"]'), null, { timeout: 90000 });
    const steps = await p.$$eval('.ibx-step', els => els.map(e => e.getAttribute('data-state') + ':' + e.textContent.trim().slice(0, 60)));
    console.log('paste steps:', steps);
    await p.screenshot({ path: '/tmp/pios-e2e-inbox.png', fullPage: true });
    const { data: srcs } = await db.from('sources').select('id, kind, title, storage_path');
    const { data: chunks } = await db.from('source_chunks').select('id, embedding').in('source_id', srcs.map(s => s.id));
    console.log('sources:', srcs.length, 'chunks:', chunks.length, 'embedded:', chunks.filter(c => c.embedding).length);
    // Upload a text file
    const f = path.join(os.tmpdir(), 'pios-upload.txt'); fs.writeFileSync(f, 'مصدر مرفوع للاختبار. Supabase Storage test file.\n');
    await p.goto('http://localhost:3100/ar/inbox'); await p.evaluate(() => document.querySelector('details.ibx-add')?.setAttribute('open', '')); // folded once sources or proposals exist
    await p.setInputFiles('input[type=file]', f);
    await p.click('.ibx-submit button[type=submit]');
    await p.waitForFunction(() => !document.querySelector('.ibx-progress[aria-busy="true"]'), null, { timeout: 90000 });
    const { data: srcs2 } = await db.from('sources').select('id, kind, storage_path');
    const up = srcs2.find(s => s.kind === 'upload'); console.log('upload stored:', !!up, 'storage_path set:', !!up?.storage_path);
    // Existence is checked in the listing, not by downloading: a download is what puts a copy in the Storage
    // CDN (served to the owner's token only, for a few seconds after deletion). The app never downloads
    // originals, so in production no cached copy exists; the check below must then see it refused at once.
    if (up?.storage_path) {
      const d = up.storage_path.slice(0, up.storage_path.lastIndexOf('/')), n = up.storage_path.slice(up.storage_path.lastIndexOf('/') + 1);
      const { data: l } = await db.storage.from('sources').list(d, { limit: 1000 }); console.log('storage object listed for owner:', !!l?.some(o => o.name === n));
    }
    // Delete each source through the UI (confirm step)
    for (let i = 0; i < srcs2.length; i++) {
      await p.goto('http://localhost:3100/ar/inbox'); await p.waitForTimeout(1500);
      const del = await p.$('.ibx-sources button:has-text("حذف")'); if (!del) { console.log('no delete button found'); process.exitCode = 1; break; }
      await del.click(); await p.waitForSelector('.ibx-confirm .ibx-danger:not([disabled])', { timeout: 20000 });
      await p.click('.ibx-confirm .ibx-danger'); await p.waitForTimeout(4000);
    }
    const { data: left } = await db.from('sources').select('id'); const { data: leftChunks } = await db.from('source_chunks').select('id');
    console.log('after delete — sources:', left.length, 'chunks:', leftChunks.length);
    if (up?.storage_path) {
      // Both must hold: gone from the listing, and a download refused (nothing warmed the CDN, see above).
      const dir = up.storage_path.slice(0, up.storage_path.lastIndexOf('/')), name = up.storage_path.slice(up.storage_path.lastIndexOf('/') + 1);
      const { data: listed, error } = await db.storage.from('sources').list(dir, { limit: 1000 });
      const removed = !error && !(listed || []).some(o => o.name === name);
      // Download must be refused on the first attempt: no retry window.
      const { data: g } = await db.storage.from('sources').download(up.storage_path); const served = !!g;
      console.log('storage object removed — listing:', removed, '| download refused:', !served); if (!removed || served) process.exitCode = 1;
    }
    console.log('page errors:', errors);
  } finally {
    const { data: rest } = await db.from('sources').select('id');
    for (const s of rest ?? []) await db.rpc('delete_source', { p_source_id: s.id });
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
