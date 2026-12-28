// Every screen, Arabic + English × desktop + mobile, signed in as the synthetic demo account
// (EVAL_EMAIL / EVAL_PASSWORD, persona Noura — rich, linked data). Read-only: it navigates and
// screenshots; it never submits a form that writes. Also records, per page: HTTP status, console
// and page errors, navigation timing, and a DOM accessibility pass (lang/dir, names of controls,
// labels, alt text, duplicate ids, one h1, visible keyboard focus, ≥44px touch targets on mobile).
// Usage: node tests/e2e/screens.cjs <outDir>   (app on :3100; npm run build && npm run start:sandbox)
const { chromium, devices } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const BASE = process.env.PIOS_BASE_URL || 'http://localhost:3100';
const OUT = process.argv[2] || 'screens';

function audit(mobile) {
  const name = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || (el.getAttribute('aria-labelledby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ') || el.textContent || el.querySelector('img[alt]')?.getAttribute('alt') || '').trim();
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const desc = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`;
  const out = { lang: document.documentElement.lang, dir: document.documentElement.dir, issues: [] };
  const add = (rule, els) => { if (els.length) out.issues.push({ rule, count: els.length, sample: [...new Set(els.map(desc))].slice(0, 4) }); };
  add('control without accessible name', [...document.querySelectorAll('button, a[href], [role=button], [role=link], [role=tab], summary')].filter((el) => visible(el) && !name(el)));
  add('form field without label', [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea')].filter((el) => visible(el) && !(el.labels && el.labels.length) && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.getAttribute('title')));
  add('image without alt', [...document.querySelectorAll('img')].filter((el) => !el.hasAttribute('alt')));
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id); add('duplicate id', [...document.querySelectorAll('[id]')].filter((e, i) => ids.indexOf(e.id) !== i));
  const h1 = document.querySelectorAll('h1').length; if (h1 !== 1) out.issues.push({ rule: 'h1 count', count: h1, sample: [] });
  if (mobile) add('touch target < 44px', [...document.querySelectorAll('button, a[href], input, select, textarea, summary, [role=button], [role=tab]')].filter((el) => {
    if (!visible(el)) return false; const r = el.getBoundingClientRect();
    if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') return false; // inline links in running text (WCAG 2.5.8 exception)
    if (r.bottom <= 0) return false; // off-screen until focused (skip link)
    if (el.closest('svg')) return false; // graph nodes: the same selection is offered by the node list beside it (2.5.8 equivalent)
    const lab = el.labels && el.labels[0] && el.labels[0].getBoundingClientRect();
    if (lab && lab.width >= 44 && lab.height >= 44) return false; // the whole label is the target
    return r.width < 44 || r.height < 44;
  }));
  const overflow = document.documentElement.scrollWidth > window.innerWidth + 1; if (overflow) out.issues.push({ rule: 'horizontal overflow', count: document.documentElement.scrollWidth - window.innerWidth, sample: [] });
  return out;
}

async function focusVisible(page) {
  await page.keyboard.press('Tab');
  return page.evaluate(() => {
    const el = document.activeElement; if (!el || el === document.body) return 'no focusable element';
    const s = getComputedStyle(el);
    return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 || (s.boxShadow && s.boxShadow !== 'none') ? 'ok' : `no visible focus on ${el.tagName.toLowerCase()}`;
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { error } = await db.auth.signInWithPassword({ email: env.EVAL_EMAIL, password: env.EVAL_PASSWORD });
  if (error) throw new Error('demo sign-in failed');
  const { data: prof } = await db.from('profiles').select('is_demo').single();
  if (!prof?.is_demo) throw new Error('not the demo account');
  const { data: vers } = await db.from('memory_versions').select('memory_id').eq('change_type', 'correction').limit(1);
  const memoryId = vers?.[0]?.memory_id ?? (await db.from('memories').select('id').limit(1)).data[0].id;
  const { data: cs } = await db.from('council_sessions').select('id').order('created_at').limit(1);
  const councilId = cs?.[0]?.id;

  const pages = [
    ['home', ''], ['brain', '/brain'], ['memory', `/memories/${memoryId}`], ['memory-new', '/memories/new'], ['inbox', '/inbox'],
    ['evolution', '/evolution'], ['record', '/evolution/record'], ['compare', '/evolution/compare?mode=recorded&a=2026-08-01&b=2026-12-01'], ['conflicts', '/evolution/conflicts'],
    ['council', '/council'], ...(councilId ? [['council-session', `/council/${councilId}`]] : []), ['dream', '/dream'], ['settings', '/settings'], ['system', '/system'],
  ];
  const report = [];
  const b = await chromium.launch();
  for (const [form, ctxOpts] of [['desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }], ['mobile', { ...devices['iPhone 13'] }]]) {
    for (const lang of (process.env.LANGS || 'ar,en').split(',')) {
      // Signed-out screens first, in a clean context.
      const anon = await b.newContext(ctxOpts); const ap = await anon.newPage();
      for (const [n, p] of [['sign-in', '/sign-in'], ['welcome', '/welcome']]) {
        const res = await ap.goto(`${BASE}/${lang}${p}`, { waitUntil: 'networkidle' });
        const a = await ap.evaluate(audit, form === 'mobile');
        await ap.screenshot({ path: path.join(OUT, `${form}-${lang}-${n}.png`), fullPage: true });
        report.push({ form, lang, page: n, status: res?.status(), url: new URL(ap.url()).pathname, audit: a });
      }
      await anon.close();

      const ctx = await b.newContext(ctxOpts); const pg = await ctx.newPage();
      const errors = []; pg.on('pageerror', (e) => errors.push(String(e).slice(0, 160))); pg.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 160)));
      await pg.goto(`${BASE}/${lang}/sign-in`); await pg.fill('#auth-email', env.EVAL_EMAIL); await pg.fill('#auth-password', env.EVAL_PASSWORD);
      await pg.click('button[type=submit]'); await pg.waitForURL((u) => u.pathname === `/${lang}`, { timeout: 20000 });
      for (const [n, p] of pages) {
        errors.length = 0;
        const t0 = Date.now();
        const res = await pg.goto(`${BASE}/${lang}${p}`, { waitUntil: 'networkidle', timeout: 45000 });
        const ms = Date.now() - t0;
        await pg.waitForTimeout(n === 'brain' ? 2500 : 600); // graph layout settles
        const timing = await pg.evaluate(() => { const t = performance.getEntriesByType('navigation')[0]; return t ? { ttfb: Math.round(t.responseStart), dcl: Math.round(t.domContentLoadedEventEnd), load: Math.round(t.loadEventEnd) } : null; });
        // Audit before the screenshot: a full-page screenshot drops Chromium's touch (pointer: coarse) emulation.
        const a = await pg.evaluate(audit, form === 'mobile');
        await pg.screenshot({ path: path.join(OUT, `${form}-${lang}-${n}.png`), fullPage: true });
        const focus = form === 'desktop' ? await focusVisible(pg) : 'n/a';
        report.push({ form, lang, page: n, status: res?.status(), url: new URL(pg.url()).pathname, ms, timing, focus, errors: [...errors], audit: a });
        process.stdout.write(`${form} ${lang} ${n.padEnd(16)} ${res?.status()} ${String(ms).padStart(5)} ms  issues ${a.issues.map((i) => `${i.rule}:${i.count}`).join(', ') || '—'}${errors.length ? `  errors ${errors.length}` : ''}${focus !== 'ok' && focus !== 'n/a' ? `  focus: ${focus}` : ''}\n`);
      }
      await ctx.close();
    }
  }
  await b.close();
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  const bad = report.filter((r) => r.status >= 400 || (r.errors && r.errors.length));
  console.log(`\n${report.length} screens · HTTP/JS errors on ${bad.length}`);
  if (bad.length) process.exitCode = 1;
})().catch((e) => { console.error('FAIL', e.message || e); process.exit(1); });
