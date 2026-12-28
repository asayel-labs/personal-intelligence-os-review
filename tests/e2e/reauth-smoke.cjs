// Re-authentication smoke test against the real Supabase project with synthetic account A.
// Needs a running production build (npx next start -p 3100, or set PIOS_E2E_PORT). Takes ~6 minutes:
// a fresh sign-in counts as a confirmation for five minutes, so the test waits for it to lapse.
// Never submits account deletion or Council deletion. Uses the pre-installed Playwright.
const { chromium } = require('playwright');
const fs = require('fs');
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const base = `http://localhost:${process.env.PIOS_E2E_PORT || 3100}`;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) process.exitCode = 1; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(`${base}/ar/sign-in`);
  await p.fill('#auth-email', env.PIOS_TEST_EMAIL_A); await p.fill('#auth-password', env.PIOS_TEST_PASSWORD);
  await p.click('button[type=submit]'); await p.waitForURL((u) => u.pathname === '/ar', { timeout: 20000 });

  // Just signed in with the password → already confirmed.
  await p.goto(`${base}/ar/settings`); await p.waitForSelector('#set-privacy', { timeout: 20000 });
  await p.waitForSelector('a[href$="export?format=json"]', { timeout: 20000 });
  check(true, 'right after sign-in the export is available');
  check((await p.request.get(`${base}/ar/settings/export?format=json`)).status() === 200, 'export route answers 200 while fresh');

  console.log('… waiting five minutes for the confirmation to lapse');
  await p.waitForTimeout(305_000);
  await p.locator('details[data-confirm=export] > summary').click(); await p.waitForSelector('#reauth-password', { timeout: 15000 });
  check(true, 'the page locks itself when the five minutes are over');
  check((await p.request.get(`${base}/ar/settings/export?format=json`)).status() === 403, 'export route refuses (403) without a fresh confirmation');
  await p.reload(); await p.locator('details[data-confirm=export] > summary').click(); await p.waitForSelector('#reauth-password', { timeout: 20000 });
  check((await p.$$('a[href$="export?format=json"]')).length === 0, 'after reload the export links are hidden behind the password field');
  check((await p.$$('#delete-confirm')).length === 0, 'account deletion is hidden too');
  const label = await p.$eval('label[for="reauth-password"]', (e) => e.textContent.trim());
  check(label.length > 0, `the password field has a label ("${label}")`);
  const h = await p.$eval('#reauth-password', (e) => e.getBoundingClientRect().height);
  const bh = await p.$eval('form:has(#reauth-password) button[type=submit]', (e) => e.getBoundingClientRect().height);
  check(h >= 44 && bh >= 44, `touch targets ≥ 44px (field ${Math.round(h)}px, button ${Math.round(bh)}px)`);

  await p.fill('#reauth-password', 'wrong-password-123');
  await p.click('form:has(#reauth-password) button[type=submit]');
  await p.waitForSelector('#reauth-password-error', { timeout: 20000 });
  const focused = await p.evaluate(() => document.activeElement && document.activeElement.id);
  check(focused === 'reauth-password', `wrong password: focus returns to the field (active: ${focused})`);
  check((await p.getAttribute('#reauth-password', 'aria-invalid')) === 'true', 'the field is marked invalid');
  check(((await p.getAttribute('#reauth-password', 'aria-describedby')) || '').includes('reauth-password-error'), 'the error describes the field');
  console.log('     error text:', (await p.textContent('#reauth-password-error')).trim());
  check((await p.request.get(`${base}/ar/settings/export?format=json`)).status() === 403, 'a wrong password unlocks nothing');

  await p.fill('#reauth-password', env.PIOS_TEST_PASSWORD);
  await p.click('form:has(#reauth-password) button[type=submit]');
  await p.waitForSelector('a[href$="export?format=json"]', { timeout: 20000 });
  check(true, 'the correct password unlocks the exports');
  const r = await p.request.get(`${base}/ar/settings/export?format=json`);
  check(r.status() === 200 && (await r.json()).format === 'personal-intelligence-os/export@1', 'export route answers 200 after confirmation');
  check((await p.$$('#delete-confirm')).length === 1, 'the typed confirmation for account deletion is shown');
  check(await p.$eval('form:has(#delete-confirm) button[type=submit]', (e) => e.disabled), 'delete stays disabled until the email is typed');

  // Arabic, RTL.
  await p.goto(`${base}/ar/settings`); await p.waitForSelector('#set-privacy', { timeout: 20000 });
  check((await p.getAttribute('html', 'dir')) === 'rtl', 'Arabic settings render right-to-left');

  // Council session page offers deletion behind an explicit confirm (not submitted).
  await p.goto(`${base}/ar/council`);
  const link = await p.$('a[href*="/ar/council/"]');
  if (link) {
    await link.click(); await p.waitForSelector('#cr-danger', { timeout: 30000 });
    await p.click('.cr-danger .mem-danger-trigger');
    check(await p.$eval('dialog.confirm', (d) => d.open), 'Council deletion opens a destructive confirm');
    await p.click('dialog.confirm button[type=button]');
    check(!(await p.$eval('dialog.confirm', (d) => d.open)), 'cancel closes it without deleting');
  } else {
    console.log('skip Council check: account A has no session');
  }
  check(errors.length === 0, `no page errors (${errors.length})`);
  await b.close();
})().catch((e) => { console.error('E2E FAIL', e.message); process.exit(1); });
