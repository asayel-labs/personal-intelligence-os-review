// Settings → "Knowledge and indexing": index unindexed knowledge (real embeddings) on the eval copy
// account, and check the demo reset control is shown only to demo accounts. Never presses reset.
const fs = require('fs');
const { chromium } = require('playwright');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const BASE = 'http://localhost:3100';

async function signIn(p, email) {
  await p.goto(`${BASE}/ar/sign-in`); await p.fill('#auth-email', email); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
  await p.click('button[type=submit]'); await p.waitForURL(u => u.pathname === '/ar', { timeout: 20000 });
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  try {
    // Account A (not a demo account): no reset control.
    let ctx = await browser.newContext(); let p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message));
    await signIn(p, env.PIOS_TEST_EMAIL_A);
    await p.goto(`${BASE}/ar/settings`); await p.waitForSelector('#set-maint');
    if (await p.locator('text=إعادة ضبط العرض').count()) throw new Error('reset shown to a non-demo account');
    console.log('A: no reset control ✓');
    await ctx.close();

    // Eval copy (is_demo): reset control present; index everything pending.
    ctx = await browser.newContext(); p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message));
    await signIn(p, env.EVAL_EMAIL || env.PIOS_TEST_EMAIL_B);
    await p.goto(`${BASE}/ar/settings`); await p.waitForSelector('#set-maint');
    if (!(await p.locator('text=إعادة ضبط العرض').count())) throw new Error('reset not shown to the demo account');
    console.log('B: reset control shown (not pressed) ✓');
    const before = (await p.locator('#set-maint ~ * .field-hint, section[aria-labelledby=set-maint] .field-hint').first().textContent()) || '';
    console.log('B before:', before.trim());
    const btn = p.locator('section[aria-labelledby=set-maint] button', { hasText: 'جهّزها الآن' });
    const free = await p.locator('section[aria-labelledby=set-maint]', { hasText: 'البحث بالمعنى يحتاج الذكاء الاصطناعي، وهو متوقف' }).count();
    if (free) {
      // Free Mode: no index button, the reason is shown instead.
      if (await btn.count()) throw new Error('index button shown in Free Mode');
      console.log('B: Free Mode — no index button, reason shown ✓');
    } else if (await btn.count()) {
      const t0 = Date.now();
      await btn.click();
      await p.waitForSelector('section[aria-labelledby=set-maint] [role=status]:has-text("اكتمل التجهيز"), section[aria-labelledby=set-maint] [role=status]:has-text("تعذّر"), section[aria-labelledby=set-maint] [role=status]:has-text("بلغنا الحد")', { timeout: 300000 });
      const status = await p.locator('section[aria-labelledby=set-maint] [role=status]').textContent();
      console.log('B status:', status.trim(), `(${Math.round((Date.now() - t0) / 1000)}s)`);
      await p.reload(); await p.waitForSelector('#set-maint');
      console.log('B after:', (await p.locator('section[aria-labelledby=set-maint] .field-hint').first().textContent()).trim());
    }
    await ctx.close();
  } finally { await browser.close(); }
  if (errors.length) { console.error('page errors:', errors); process.exit(1); }
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
