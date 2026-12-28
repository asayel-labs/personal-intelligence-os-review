// Council Room, live (test account A, real OpenAI, real Supabase): seeds 5 synthetic memories with embeddings,
// runs a full session through the UI (frame → 4 assessments → 4 cross-reviews → map → synthesis), approves the
// decision with an edit, then checks in the database. Deletes everything it created.
// Needs: npm run build && npm run start:sandbox; run with NODE_USE_ENV_PROXY=1 (embeddings for the seed).
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
async function embed(text) {
  const r = await fetch('https://api.openai.com/v1/embeddings', { method: 'POST', headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'text-embedding-3-small', input: text }) });
  return `[${(await r.json()).data[0].embedding.join(',')}]`;
}
(async () => {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await db.auth.signInWithPassword({ email: env.PIOS_TEST_EMAIL_A, password: env.PIOS_TEST_PASSWORD });
  const seed = [
    ['decision', 'عرض عمل في الرياض', 'وصلني عرض عمل بدوام كامل في شركة تقنية بالرياض براتب ثابت، يبدأ في يناير ٢٠٢٧.'],
    ['fact', 'دخل العمل الحر', 'دخلي من العمل الحر متذبذب: بين ٦ و١٤ ألف ريال شهرياً خلال آخر ستة أشهر.'],
    ['goal', 'إنهاء رسالة الماجستير', 'أريد إنهاء رسالة الماجستير قبل يونيو ٢٠٢٧، وتحتاج وقتاً مرناً للبحث.'],
    ['belief', 'أفضّل الاستقلالية', 'أعمل بأفضل شكل حين أختار مشاريعي ووقتي بنفسي.'],
    ['fact', 'تأمين صحي', 'العمل الحر لا يوفر لي تأميناً صحياً، والعرض يشمل تأميناً عائلياً.'],
  ];
  const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  let sessionId;
  const t0 = Date.now();
  try {
    for (const [kind, title, content] of seed) {
      const { error } = await db.rpc('create_memory', { p_kind: kind, p_title: title, p_content: content, p_embedding: await embed(`${title}\n${content}`) });
      if (error) throw error;
    }
    await p.goto('http://localhost:3100/ar/sign-in'); await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
    await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
    await p.goto('http://localhost:3100/ar/council');
    await p.check('input[name=mode][value=full]'); // light is the form default
    await p.fill('#council-q', 'هل أقبل عرض العمل في الرياض أم أستمر في العمل الحر؟');
    await p.click('.council-ask button[type=submit]');
    await p.waitForURL(/\/ar\/council\/[0-9a-f-]{36}/, { timeout: 30000 });
    sessionId = p.url().match(/council\/([0-9a-f-]{36})/)[1];
    let status = '';
    for (let i = 0; i < 90; i++) {
      await p.waitForTimeout(5000);
      const { data } = await db.from('council_sessions').select('status, tokens_used, token_budget').eq('id', sessionId).single();
      status = data.status;
      if (['awaiting_decision', 'decided', 'aborted'].includes(status)) break;
      if (i % 6 === 5) { const btn = await p.$('.cr-runner-bar button.btn-solid:not([disabled])'); if (btn) await btn.click(); }
    }
    const { data: s } = await db.from('council_sessions').select('status, tokens_used, token_budget, evidence_snapshot').eq('id', sessionId).single();
    const { data: turns } = await db.from('council_turns').select('step, advisor, content, tokens_in, tokens_out').eq('session_id', sessionId).order('step');
    console.log('session:', s.status, '| turns (= model calls):', turns.length, '| tokens', s.tokens_used, '/', s.token_budget, '| evidence items', s.evidence_snapshot.length, `| ${Math.round((Date.now() - t0) / 1000)} s`);
    console.log('steps:', turns.map(t => `${t.step}:${t.advisor}`).join(' '));
    const per = {}; for (const t of turns) { const k = per[t.step] ??= { calls: 0, in: 0, cached: 0, out: 0 }; k.calls++; k.in += t.tokens_in; k.out += t.tokens_out; k.cached += t.content?.usage?.cached_in ?? 0; }
    console.log('tokens per step (in / of which cached / out):', Object.entries(per).map(([st, k]) => `${st}: ${k.in} / ${k.cached} / ${k.out}`).join(' · '));
    const step2 = turns.filter(t => t.step === 2);
    console.log('step-2 inputs saw no peers: ', step2.every(t => Array.isArray(t.content?.inputs?.peers) && t.content.inputs.peers.length === 0), step2.length, 'assessments');
    await p.goto(`http://localhost:3100/ar/council/${sessionId}`); await p.waitForTimeout(3000);
    await p.screenshot({ path: '/tmp/pios-e2e-council.png', fullPage: true });
    const claims = await p.$$eval('.claims .claim', els => els.map(e => e.getAttribute('data-kind')));
    const chips = await p.$$eval('.cite-chip', els => els.map(e => e.getAttribute('data-ok')));
    console.log('synthesis claims:', claims.join(','), '| citation chips ok:', chips.filter(x => x === '1').length + '/' + chips.length);
    if (s.status === 'awaiting_decision') {
      await p.click('.cr-decide-edit summary'); // the decision text sits in a fold
      await p.fill('#cr-d-title', 'قرار: عرض الرياض (معدّل في الاختبار)');
      await p.click('.cr-decide-actions button.btn-solid'); await p.waitForTimeout(6000);
      const { data: s2 } = await db.from('council_sessions').select('status, decision_memory_id').eq('id', sessionId).single();
      const { data: v } = s2.decision_memory_id ? await db.from('memory_versions').select('title, origin, proposal_id').eq('memory_id', s2.decision_memory_id) : { data: [] };
      const { data: ev } = v.length ? await db.from('evidence').select('id').in('subject_version_id', (await db.from('memory_versions').select('id').eq('memory_id', s2.decision_memory_id)).data.map(x => x.id)) : { data: [] };
      console.log('', s2.status, '| decision memory:', !!s2.decision_memory_id, '| title edited:', v[0]?.title?.includes('معدّل'), '| origin:', v[0]?.origin, '| via proposal:', !!v[0]?.proposal_id, '| evidence rows:', ev.length);
    }
    const { data: usage } = await db.from('usage_events').select('kind, model').eq('kind', 'council').gte('created_at', new Date(t0).toISOString());
    const by = {}; for (const u of usage) by[u.model] = (by[u.model] || 0) + 1;
    console.log('council usage events by model:', JSON.stringify(by), '| page errors:', errors);
  } finally {
    if (sessionId) { await db.from('council_sessions').delete().eq('id', sessionId); }
    const { data: m } = await db.from('memories').select('id'); for (const x of m ?? []) await db.rpc('delete_memory', { p_memory_id: x.id });
    const { data: bs } = await db.from('review_batches').select('id'); for (const x of bs ?? []) await db.from('review_batches').delete().eq('id', x.id);
    const left = await Promise.all(['memories', 'council_sessions', 'review_batches'].map(async tb => `${tb}=${(await db.from(tb).select('id')).data.length}`));
    console.log('after cleanup:', left.join(' '));
    await b.close();
  }
})().catch(e => { console.error('FAIL', e.message || e); process.exit(1); });
