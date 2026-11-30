'use strict';
// Browser end-to-end check (Playwright + Chromium) against a running server: BASE_URL=http://127.0.0.1:3111
// Two users chat; checks ticks, refresh of short-lived tokens, offline sending and the reconnect.
const { chromium } = require('playwright');
const assert = require('assert');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const step = async (name, fn) => { try { await fn(); n++; console.log('  ok   ' + name); } catch (e) { console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const browser = await chromium.launch();
  const mk = async () => { const ctx = await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 2 }); const page = await ctx.newPage(); page.on('pageerror', (e) => { console.log('  PAGEERROR', e.message); process.exitCode = 1; }); return { ctx, page }; };
  const A = await mk(), B = await mk();
  const suffix = Date.now().toString(36).slice(-5);
  const ua = 'ann' + suffix, ub = 'ben' + suffix;
  const shot = (p, name) => SHOTS ? p.screenshot({ path: `${SHOTS}/${name}.png` }) : null;

  const register = async (p, u, name) => {
    await p.goto(BASE);
    await p.getByRole('button', { name: 'Регистрация' }).click();
    await p.fill('#f-user', u); await p.fill('#f-name', name); await p.fill('#f-pass', 'e2e-' + u + '-pass');
    await p.getByRole('button', { name: 'Создать аккаунт' }).click();
    await p.locator('.codebox').waitFor();
    await p.locator('#saved').check(); await p.getByRole('button', { name: /продолжить/ }).click();
    await p.locator('nav.tabs').waitFor();
  };

  console.log('Browser E2E');
  await step('first launch shows the login screen with the DARK look', async () => {
    await A.page.goto(BASE); await A.page.locator('.auth').waitFor(); await shot(A.page, '01-login');
  });
  await step('two users register', async () => {
    // the very first account may need the owner setup; registration is open by default in a fresh DB
    await register(A.page, ua, 'Ann'); await register(B.page, ub, 'Ben'); await shot(A.page, '02-chats-empty');
  });
  await step('Ann finds Ben and opens a chat', async () => {
    await A.page.getByRole('button', { name: 'Контакты' }).click();
    await A.page.getByPlaceholder('Найти человека').fill(ub);
    await A.page.locator('button.row', { hasText: '@' + ub }).first().click();
    await A.page.getByRole('button', { name: 'Написать', exact: true }).click();
    await A.page.locator('textarea').waitFor();
  });
  await step('message arrives live; sender sees "delivered" (two grey ticks)', async () => {
    await A.page.fill('textarea', 'привет, Бен'); await A.page.keyboard.press('Enter');
    await B.page.getByRole('button', { name: 'Чаты' }).click();
    await B.page.getByText('привет, Бен').first().waitFor({ timeout: 8000 });
    await A.page.locator('.msg.out .ck[title="Доставлено"], .msg.out .ck[title="Прочитано"]').first().waitFor({ timeout: 8000 });
  });
  await step('Ben opens the chat: Ann sees "read" (neon ticks)', async () => {
    await B.page.locator('button.row').first().click();
    await B.page.locator('textarea').waitFor();
    await A.page.locator('.msg.out .ck.read').first().waitFor({ timeout: 8000 });
    await shot(A.page, '03-chat-read'); await shot(B.page, '04-chat-ben');
  });
  await step('typing indicator reaches the other side', async () => {
    await B.page.locator('textarea').pressSequentially('пишу', { delay: 60 });
    await A.page.getByText(/печата/i).first().waitFor({ timeout: 6000 });
  });
  await step('offline send keeps the message as "not sent", retry delivers it', async () => {
    await A.ctx.setOffline(true);
    await A.page.fill('textarea', 'сообщение без сети'); await A.page.keyboard.press('Enter');
    await A.page.locator('.bub.failed').waitFor({ timeout: 30000 });
    await A.page.locator('#netbar').waitFor({ state: 'visible' });
    await shot(A.page, '05-offline');
    await A.ctx.setOffline(false);
    await A.page.locator('.bub.failed').click();
    await A.page.getByRole('button', { name: 'Повторить отправку' }).click();
    await B.page.getByText('сообщение без сети').first().waitFor({ timeout: 10000 });
    await A.page.locator('.bub.failed').waitFor({ state: 'detached' });
  });
  await step('session survives access-token expiry (silent refresh)', async () => {
    // server runs with ACCESS_TOKEN_TTL_MS=4000 in this test, so this wait outlives several tokens
    await sleep(6000);
    await A.page.fill('textarea', 'после обновления токена'); await A.page.keyboard.press('Enter');
    await B.page.getByText('после обновления токена').first().waitFor({ timeout: 10000 });
    const me = await A.page.evaluate(() => fetch('/api/me', { headers: { 'x-dm': '1' } }).then((r) => r.status));
    assert.equal(me, 200);
  });
  await step('page reload keeps the user signed in', async () => {
    await A.page.reload(); await A.page.locator('nav.tabs').waitFor({ timeout: 15000 });
  });
  await step('profile and settings screens open and show the server check', async () => {
    await A.page.getByRole('button', { name: 'Назад' }).click();
    await A.page.getByRole('button', { name: 'Профиль' }).click();
    await A.page.getByText('Приватность и уведомления').waitFor();
    await shot(A.page, '06-profile');
    await A.page.getByRole('button', { name: 'Проверить' }).click();
    await A.page.getByText('Сервер отвечает').waitFor({ timeout: 8000 });
  });
  await step('logout returns to login and the session is really dead', async () => {
    await A.page.getByRole('button', { name: 'Выйти из аккаунта' }).click();
    await A.page.locator('.auth').waitFor();
    const st = await A.page.evaluate(() => fetch('/api/me', { headers: { 'x-dm': '1' } }).then((r) => r.status));
    assert.equal(st, 401);
  });
  await browser.close();
  console.log(`\n${n} passed${process.exitCode ? ', FAILURES above' : ''}`);
})();
