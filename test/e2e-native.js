'use strict';
// Runs the web client in "app mode": a fake Capacitor makes it use Bearer tokens (no cookies) and the stored server address,
// the same code path as the Android app. BASE_URL=http://127.0.0.1:3111, server started with ACCESS_TOKEN_TTL_MS=4000.
const { chromium } = require('playwright');
const assert = require('assert');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
let n = 0;
const step = async (name, fn) => { try { await fn(); n++; console.log('  ok   ' + name); } catch (e) { console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };
const fake = (base) => `
  window.__prefs = JSON.parse(localStorage.getItem('__prefs') || '{"server_url":${JSON.stringify(base)}}');
  const save = () => localStorage.setItem('__prefs', JSON.stringify(window.__prefs));
  const Pref = { get: async ({key}) => ({ value: window.__prefs[key] ?? null }), set: async ({key, value}) => { window.__prefs[key] = value; save(); }, remove: async ({key}) => { delete window.__prefs[key]; save(); } };
  window.Capacitor = { isNativePlatform: () => true, registerPlugin: (name) => name === 'Preferences' ? Pref : null };`;
(async () => {
  const browser = await chromium.launch();
  const mk = async () => { const ctx = await browser.newContext({ viewport: { width: 400, height: 800 } }); await ctx.addInitScript(fake(BASE)); const page = await ctx.newPage(); page.on('pageerror', (e) => { console.log('  PAGEERROR', e.message); process.exitCode = 1; }); return { ctx, page }; };
  const A = await mk(), B = await mk();
  const sfx = Date.now().toString(36).slice(-5), ua = 'nat' + sfx, ub = 'nbt' + sfx;
  const register = async (p, u) => {
    await p.goto(BASE + '/');
    await p.getByRole('button', { name: 'Регистрация' }).click();
    await p.fill('#f-user', u); await p.fill('#f-name', u); await p.fill('#f-pass', 'native-' + u + '-pass');
    await p.getByRole('button', { name: 'Создать аккаунт' }).click();
    await p.locator('.codebox').waitFor(); await p.locator('#saved').check(); await p.getByRole('button', { name: /продолжить/ }).click();
    await p.locator('nav.tabs').waitFor();
  };
  console.log('App-mode E2E (Bearer tokens, no cookies)');
  await step('register in app mode: tokens are kept in app storage, no auth cookie is set', async () => {
    await register(A.page, ua); await register(B.page, ub);
    const cookies = await A.ctx.cookies();
    assert.equal(cookies.filter((c) => /^dm_/.test(c.name)).length, 0, 'no dm_ cookies in app mode');
    const t = JSON.parse(await A.page.evaluate(() => window.__prefs.tokens));
    assert.ok(t.access_token && t.refresh_token);
  });
  await step('chat works over Bearer + one-time ws ticket', async () => {
    await A.page.getByRole('button', { name: 'Контакты' }).click();
    await A.page.getByPlaceholder('Найти человека').fill(ub);
    await A.page.locator('button.row', { hasText: '@' + ub }).first().click();
    await A.page.getByRole('button', { name: 'Написать', exact: true }).click();
    await A.page.fill('textarea', 'из приложения'); await A.page.keyboard.press('Enter');
    await B.page.getByRole('button', { name: 'Чаты' }).click();
    await B.page.locator('button.row', { hasText: 'из приложения' }).waitFor({ timeout: 8000 });
    await A.page.locator('.msg.out .ck[title="Доставлено"], .msg.out .ck[title="Прочитано"]').first().waitFor({ timeout: 8000 });
  });
  await step('token refresh keeps the app signed in and rotates the stored refresh token', async () => {
    const before = JSON.parse(await A.page.evaluate(() => window.__prefs.tokens)).refresh_token;
    await new Promise((r) => setTimeout(r, 6000));
    await A.page.fill('textarea', 'после истечения'); await A.page.keyboard.press('Enter');
    await B.page.locator('button.row', { hasText: 'после истечения' }).waitFor({ timeout: 10000 });
    const after = JSON.parse(await A.page.evaluate(() => window.__prefs.tokens)).refresh_token;
    assert.notEqual(before, after);
  });
  await step('avatar is shown through an authorised blob request', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await A.page.evaluate(async (b64) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const r = await DM.api('POST', '/me/avatar', undefined, new Blob([u], { type: 'image/png' })); DM.me = Object.assign(r.user, { support: null }); }, png);
    await A.page.getByRole('button', { name: 'Назад' }).click();
    await A.page.getByRole('button', { name: 'Профиль' }).click();
    await A.page.waitForFunction(() => { const a = document.querySelector('.ava.big'); return a && /^url\("blob:/.test(a.style.backgroundImage); }, null, { timeout: 8000 });
  });
  await step('reload: the app restores the session from stored tokens', async () => {
    await A.page.reload(); await A.page.locator('nav.tabs').waitFor({ timeout: 15000 });
  });
  await step('unreachable server shows the retry screen, not a blank page', async () => {
    await A.page.evaluate(() => { window.__prefs.server_url = 'https://127.0.0.1:9'; localStorage.setItem('__prefs', JSON.stringify(window.__prefs)); });
    await A.page.reload();
    await A.page.getByText(/Просыпаю сервер|Сервер не отвечает/).waitFor({ timeout: 20000 });
    await A.page.getByText('Сервер:').waitFor();
  });
  await step('logout clears the stored tokens', async () => {
    await B.page.getByRole('button', { name: 'Назад' }).click().catch(() => {});
    await B.page.getByRole('button', { name: 'Профиль' }).click();
    await B.page.getByRole('button', { name: 'Выйти из аккаунта' }).click();
    await B.page.locator('.auth').waitFor();
    assert.equal(await B.page.evaluate(() => window.__prefs.tokens ?? null), null);
  });
  await browser.close();
  console.log(`\n${n} passed${process.exitCode ? ', FAILURES above' : ''}`);
})();
