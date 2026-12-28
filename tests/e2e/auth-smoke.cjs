// End-to-end smoke test against the real Supabase project with the synthetic test account A.
// Needs a running production build: npm run build && npx next start -p 3100; then npm run test:e2e.
// Uses the pre-installed Playwright (not a project dependency).
const { chromium } = require('playwright');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  await p.goto('http://localhost:3100/ar'); console.log('redirected to', new URL(p.url()).pathname);
  await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', 'wrong-password-123');
  await p.click('button[type=submit]'); await p.waitForSelector('.field-error', {timeout: 15000});
  console.log('wrong password message:', (await p.textContent('.field-error')).trim());
  await p.fill('#auth-password', env.PIOS_TEST_PASSWORD); await p.click('button[type=submit]');
  await p.waitForURL(u => u.pathname === '/ar', {timeout: 20000}); console.log('signed in →', new URL(p.url()).pathname);
  // Home: the brain (with knowledge) or the empty state that points to the inbox (account A is empty between tests).
  await p.waitForSelector('.home-mind .home-brain:not(.skeleton), .home-mind .state', {timeout: 20000});
  console.log('home mind:', await p.$eval('.home-mind', (e) => (e.querySelector('.home-brain:not(.skeleton)') ? 'brain' : 'empty state')));
  await p.screenshot({ path: '/tmp/pios-e2e-today.png', fullPage: false });
  await p.goto('http://localhost:3100/ar/settings'); await p.waitForSelector('text=pios.test.a@example.com', {timeout: 20000}); console.log('settings shows account');
  const r = await p.request.get('http://localhost:3100/ar/settings/export?format=json'); const j = await r.json();
  console.log('export json:', r.status(), j.format, 'memories', j.memories.length, 'profile?', !!j.profile);
  const z = await p.request.get('http://localhost:3100/ar/settings/export?format=obsidian'); console.log('export zip:', z.status(), z.headers()['content-type']);
  const anon = await (await chromium.launch()).newPage(); const ar = await anon.request.get('http://localhost:3100/ar/settings/export?format=json', {maxRedirects:0}); console.log('anon export:', ar.status());
  await p.click('text=اخرج'); await p.waitForURL(u => u.pathname === '/ar/sign-in', {timeout: 15000}); console.log('signed out →', new URL(p.url()).pathname);
  console.log('page errors:', errors.length);
  process.exit(0);
})().catch(e => { console.error('E2E FAIL', e.message); process.exit(1); });
