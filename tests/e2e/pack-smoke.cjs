// Knowledge pack import on real data, test account A, synthetic pack (fictional persona).
// Upload → browser preview → import → verify in the database: versions with source and marker, history,
// verbatim evidence, inferred link, open goal_tension conflict, one review batch; a second import adds
// nothing; no usage_events row (zero model calls). Cleans up after itself. Needs a production build on :3100.
// PACK_NEW_KINDS=1 uses interest/lesson + inference (only once the migration is applied).
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs'); const os = require('os'); const path = require('path');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const NEW = process.env.PACK_NEW_KINDS === '1';
const stamp = Date.now();
const pack = {
  format: 'pios-knowledge-pack', version: 1, title: `حزمة اختبار ${stamp}`, status: 'approved',
  approved_at: '2026-11-20', information_date: '2026-11-18',
  sources: [{ ref: 'q', title: 'استبيان تجريبي', kind: 'questionnaire' }],
  items: [
    { ref: 'a', kind: NEW ? 'interest' : 'idea', title: 'الري الذكي', content: `أهتم بأنظمة الري الذكي ${stamp}.`, sources: ['q'] },
    { ref: 'b', kind: 'goal', title: 'العمل في التقنية الزراعية', content: 'هدفي العمل في شركة تقنية زراعية.', valid_from: '2026-06-01',
      history: [{ content: 'هدفي العمل في شركة استشارات.', valid_from: '2025-09-01', reason: 'قبل المشروع' }] },
    { ref: 'c', kind: NEW ? 'lesson' : 'belief', epistemic: NEW ? 'inference' : 'belief', title: 'التخطيط المبكر', content: 'قد يسهم التخطيط المبكر في تقليل التوتر.' },
    { ref: 'd', kind: 'project', title: 'تدريب صيفي', content: 'تدريب صيفي (تاريخ غير محسوم).', status: 'needs_review', note: 'تعارض في التاريخ' },
  ],
  links: [
    { from: 'a', to: 'b', relation: 'advances_goal', reason: 'الاهتمام يخدم الهدف', inferred: true },
    { from: 'd', to: 'a', relation: 'relates_to', reason: 'في المجال نفسه' },
  ],
  tensions: [{ a: 'c', b: 'b', explanation: 'توتر تجريبي.', kind: 'goal_tension' }],
};
const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) process.exitCode = 1; };

(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const { data: u0 } = await db.from('usage_events').select('id').order('id', { ascending: false }).limit(1);
  const usageBefore = u0?.[0]?.id ?? 0;
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pios-pack-')), 'pack.json'); fs.writeFileSync(f, JSON.stringify(pack));
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  let sourceId = null;
  try {
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    const run = async (shot) => {
      await p.goto('http://localhost:3100/ar/inbox');
      await p.evaluate(() => document.querySelector('details.ibx-add')?.setAttribute('open', '')); // folded once sources or proposals exist
      const box = p.locator('details.ibx-import', { hasText: 'استيراد معلومات راجعتها' });
      await box.locator('summary').click();
      await box.locator('input[type=file]').setInputFiles(f);
      await box.locator('.ibx-pack').waitFor({ timeout: 10000 });
      const preview = await box.locator('.ibx-pack').innerText();
      if (shot) await p.screenshot({ path: '/tmp/pios-e2e-pack-preview.png', fullPage: true });
      await box.locator('.ibx-submit button').click();
      await box.locator('.ibx-import-status:has-text("أُنشئ")').waitFor({ timeout: 90000 });
      return { preview, status: await box.locator('.ibx-import-status').innerText() };
    };
    const first = await run(true);
    assert(/3 معلومة معتمدة \(4 نسخة\) · 1 للمراجعة/.test(first.preview), `preview summary: ${first.preview.split('\n')[1]}`);
    assert(/أُنشئ 3 عنصراً \(4 نسخة\)/.test(first.status), `first import: ${first.status}`);
    assert(/1 تعارض محتمل جديد للمراجعة \(مسجّل مسبقًا 0\)/.test(first.status), `first import opens the tension: ${first.status}`);

    const { data: src } = await db.from('sources').select('id, title').eq('title', `Knowledge pack · ${pack.title}`);
    sourceId = src?.[0]?.id; assert(!!sourceId, 'pack stored as one source');
    const { data: vers } = await db.from('memory_versions').select('id, memory_id, change_type, change_reason, valid_from, sys_to, epistemic_status').eq('source_id', sourceId);
    const marked = vers.filter(v => /\(item [abc], version \d\/\d\)/.test(v.change_reason ?? ''));
    assert(marked.length === 4, `4 stored states with markers (got ${marked.length})`);
    assert(marked.every(v => /approved by the owner on 2026-11-20/.test(v.change_reason)), 'approval date kept in every reason');
    const goal = marked.filter(v => /item b,/.test(v.change_reason));
    assert(goal.length === 2 && goal.some(v => v.change_type === 'update' && v.valid_from.startsWith('2026-06-01')), 'history: create 2025-09 then update 2026-06');
    if (NEW) assert(marked.some(v => v.epistemic_status === 'inference'), 'inference stored as its own status');
    const { data: ev } = await db.from('evidence').select('subject_version_id, quote, cited_chunk_id').in('subject_version_id', marked.map(v => v.id));
    const { data: ch } = await db.from('source_chunks').select('id, content').eq('source_id', sourceId);
    assert(ev.length === 4 && ev.every(e => ch.find(c => c.id === e.cited_chunk_id)?.content.includes(e.quote)), `verbatim evidence for each state (${ev.length})`);
    const mems = [...new Set(marked.map(v => v.memory_id))];
    const { data: links } = await db.from('memory_links').select('relation_type, classification, reason').in('from_memory_id', mems).is('sys_to', null);
    assert(links.length === 1 && links[0].classification === 'inferred' && /^Approved inference/.test(links[0].reason), 'one inferred link, labelled');
    const { data: conf } = await db.from('conflicts').select('kind, status, detected_by, explanation').in('version_a', marked.map(v => v.id));
    const { data: conf2 } = await db.from('conflicts').select('kind, status, detected_by').in('version_b', marked.map(v => v.id));
    const allConf = [...(conf ?? []), ...(conf2 ?? [])];
    assert(allConf.length >= 1 && allConf.every(c => c.kind === 'goal_tension' && c.status === 'open' && c.detected_by === 'user'), 'tension → open goal_tension conflict');
    const { data: batches } = await db.from('review_batches').select('id').eq('source_id', sourceId);
    const { data: props } = await db.from('proposals').select('type, status').eq('source_id', sourceId);
    assert(batches.length === 1 && props.length === 2 && props.every(x => x.status === 'pending'), `one review batch: memory + link proposals (${props.map(x => x.type)})`);

    const second = await run(false);
    assert(/أُنشئ 0 عنصراً \(0 نسخة\) · موجود مسبقاً 3/.test(second.status), `re-import adds nothing: ${second.status}`);
    assert(/0 تعارض محتمل جديد للمراجعة \(مسجّل مسبقًا 1\)/.test(second.status), `re-import reports the tension as already recorded, not new: ${second.status}`);
    const { data: vers2 } = await db.from('memory_versions').select('id').eq('source_id', sourceId);
    const { data: batches2 } = await db.from('review_batches').select('id').eq('source_id', sourceId);
    assert(vers2.length === vers.length && batches2.length === 1, 'no duplicate versions or batches');

    const { data: u1 } = await db.from('usage_events').select('id').gt('id', usageBefore);
    assert((u1 ?? []).length === 0, 'zero usage_events rows (no model call)');
    assert(errors.length === 0, `page errors: ${errors.length}`);
  } finally {
    if (sourceId) {
      const { data: v } = await db.from('memory_versions').select('memory_id').eq('source_id', sourceId);
      for (const id of new Set((v ?? []).map(x => x.memory_id))) await db.rpc('delete_memory', { p_memory_id: id });
      const { data: bt } = await db.from('review_batches').select('id').eq('source_id', sourceId);
      for (const x of bt ?? []) await db.rpc('reject_batch', { p_batch_id: x.id });
      await db.rpc('delete_source', { p_source_id: sourceId });
    }
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
