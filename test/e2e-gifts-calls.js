'use strict';
// Browser end-to-end check of DARK coins, gifts and WebRTC calls. Chromium runs with a fake camera and microphone,
// so the call really sets up a peer connection between two browser contexts (media goes through the loopback).
// BASE_URL=http://127.0.0.1:3111 node test/e2e-gifts-calls.js   (SHOTS=dir saves screenshots)
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const SHOTS = process.env.SHOTS || '';
let ok = 0;
const step = async (name, fn) => { try { await fn(); ok++; console.log('  ok   ' + name); } catch (e) { console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const mk = async () => {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 2, permissions: ['camera', 'microphone'] });
    const page = await ctx.newPage(); page.on('pageerror', (e) => { console.log('  PAGEERROR', e.message); process.exitCode = 1; }); return { ctx, page };
  };
  const A = await mk(), B = await mk();
  const sfx = Date.now().toString(36).slice(-5), ua = 'gia' + sfx, ub = 'gib' + sfx;
  const shot = (p, n) => SHOTS ? p.screenshot({ path: `${SHOTS}/${n}.png` }) : null;
  const register = async (p, u, name) => {
    await p.goto(BASE);
    await p.getByRole('button', { name: 'Регистрация' }).click();
    await p.fill('#f-user', u); await p.fill('#f-name', name); await p.fill('#f-pass', 'e2e-' + u + '-pass');
    await p.getByRole('button', { name: 'Создать аккаунт' }).click();
    await p.locator('.codebox').waitFor();
    await p.locator('#saved').check(); await p.getByRole('button', { name: /продолжить/ }).click();
    await p.locator('nav.tabs').waitFor();
  };
  console.log('Browser E2E: coins, gifts, calls');
  await step('two users register; each starts with 10 DARK coins', async () => {
    await register(A.page, ua, 'Gia'); await register(B.page, ub, 'Gib');
    await A.page.getByRole('button', { name: 'Подарки' }).click();
    await A.page.locator('.bal').getByText('10', { exact: true }).waitFor({ timeout: 8000 });
    await shot(A.page, '10-shop');
  });
  await step('daily bonus gives +1 and can not be taken twice today', async () => {
    await A.page.getByRole('button', { name: 'Забрать +1' }).click();
    await A.page.locator('.bal').getByText('11', { exact: true }).waitFor({ timeout: 5000 });
    await A.page.getByText(/Через/).first().waitFor();
    if (!(await A.page.getByRole('button', { name: /Через/ }).isDisabled())) throw new Error('claim button should be disabled');
  });
  await step('buy a gift for yourself: price is taken, it shows in "Мои"', async () => {
    const before = Number(await A.page.locator('.bal span').innerText());
    await A.page.locator('.gcard').first().click();
    await A.page.getByRole('button', { name: /Купить себе за/ }).click();
    await A.page.getByRole('button', { name: /^Купить за/ }).click();
    await A.page.getByText(/Куплено:/).first().waitFor({ timeout: 6000 });
    await A.page.locator('.segs button', { hasText: 'Мои' }).click();
    await A.page.locator('.gcard').first().waitFor();
    const after = Number(await A.page.locator('.bal span').innerText());
    if (!(after < before)) throw new Error('balance did not drop: ' + before + ' -> ' + after);
    await shot(A.page, '11-mine');
  });
  await step('Gia opens a chat with Gib and sends him a gift; Gib sees it live in the chat', async () => {
    await A.page.getByRole('button', { name: 'Контакты' }).click();
    await A.page.getByPlaceholder('Найти человека').fill(ub);
    await A.page.locator('button.row', { hasText: '@' + ub }).first().click();
    await A.page.getByRole('button', { name: 'Написать', exact: true }).click();
    await A.page.locator('textarea').waitFor();
    await A.page.getByRole('button', { name: 'Подарок', exact: true }).click();
    await A.page.locator('.gcard').first().click();
    await A.page.getByRole('button', { name: /^Подарить за/ }).click();
    await A.page.locator('.giftcard').first().waitFor({ timeout: 8000 });
    await B.page.getByRole('button', { name: 'Чаты' }).click();
    await B.page.locator('button.row').first().click();
    await B.page.locator('.giftcard').first().waitFor({ timeout: 8000 });
    await shot(B.page, '12-gift-in-chat');
  });
  await step('Gib owns the gift (it is in his collection)', async () => {
    await B.page.getByRole('button', { name: 'Назад' }).click();
    await B.page.getByRole('button', { name: 'Подарки' }).click();
    await B.page.locator('.segs button', { hasText: 'Мои' }).click();
    await B.page.locator('.gcard').first().waitFor({ timeout: 6000 });
  });
  await step('voice call: Gib rings, Gia answers, both sides get a connected call with a running timer', async () => {
    await B.page.getByRole('button', { name: 'Чаты' }).click();
    await B.page.locator('button.row').first().click();
    await B.page.getByRole('button', { name: 'Позвонить', exact: true }).click();
    await A.page.locator('.callv').waitFor({ timeout: 8000 });
    await A.page.locator('.callv .cstat', { hasText: 'Входящий звонок' }).waitFor();
    await shot(A.page, '13-incoming-call');
    await A.page.getByRole('button', { name: 'Принять' }).click();
    await A.page.locator('.callv .cstat', { hasText: /^\d\d:\d\d$/ }).waitFor({ timeout: 20000 });
    await B.page.locator('.callv .cstat', { hasText: /^\d\d:\d\d$/ }).waitFor({ timeout: 20000 });
    await shot(B.page, '14-call-active');
  });
  await step('media really flows: the remote audio track is live on both sides', async () => {
    for (const P of [A.page, B.page]) {
      const live = await P.evaluate(() => { const a = document.querySelector('.callv audio'); const s = a && a.srcObject; return !!(s && s.getAudioTracks().some((t) => t.readyState === 'live')); });
      if (!live) throw new Error('no live remote audio track');
    }
  });
  await step('hang up ends the call on both sides and leaves a history line in the chat', async () => {
    await B.page.getByRole('button', { name: 'Завершить' }).click();
    await B.page.locator('.callv').waitFor({ state: 'detached', timeout: 8000 });
    await A.page.locator('.callv').waitFor({ state: 'detached', timeout: 8000 });
    await B.page.locator('.callmsg').first().waitFor({ timeout: 8000 });
  });
  await step('video call connects and shows the remote video element with frames', async () => {
    await B.page.getByRole('button', { name: 'Видеозвонок', exact: true }).click();
    await A.page.locator('.callv .cstat', { hasText: 'Входящий видеозвонок' }).waitFor({ timeout: 8000 });
    await A.page.getByRole('button', { name: 'Принять' }).click();
    await A.page.locator('.callv.vid').waitFor({ timeout: 20000 });
    await B.page.locator('.callv.vid').waitFor({ timeout: 20000 });
    await A.page.waitForFunction(() => { const v = document.querySelector('.callv .cremote'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
    await shot(A.page, '15-video-call');
    await A.page.getByRole('button', { name: 'Завершить' }).click();
    await B.page.locator('.callv').waitFor({ state: 'detached', timeout: 8000 });
  });
  await step('decline works and the caller is told', async () => {
    await B.page.getByRole('button', { name: 'Позвонить', exact: true }).click();
    await A.page.getByRole('button', { name: 'Отклонить' }).click();
    await B.page.locator('.callv').waitFor({ state: 'detached', timeout: 8000 });
  });
  console.log('\n' + ok + ' passed');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
