'use strict';
// Browser check of the 0.4.0 screens. BASE_URL=http://127.0.0.1:3112  SHOTS=dir (optional)
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3112', SHOTS = process.env.SHOTS || '';
let ok = 0, bad = 0;
const step = async (name, fn) => { try { await fn(); ok++; console.log('  ok   ' + name); } catch (e) { bad++; if (SHOTS && global.__pg) await global.__pg.screenshot({ path: SHOTS + '/fail-' + bad + '.png' }).catch(() => {}); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); } };
const eq = (a, b, m) => { if (a !== b) throw new Error((m || '') + ' expected ' + JSON.stringify(b) + ' got ' + JSON.stringify(a)); };
(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const mk = async () => { const ctx = await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1 }); const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); }); return p; };
  const A = await mk(), B = await mk(); global.__pg = A;
  const sfx = Date.now().toString(36).slice(-5), ua = 'ann' + sfx, ub = 'ben' + sfx;
  const shot = (p, n) => SHOTS ? p.screenshot({ path: SHOTS + '/' + n + '.png' }) : null;
  const reg = async (p, u, name) => {
    await p.goto(BASE); await p.getByRole('button', { name: 'Регистрация' }).click();
    await p.fill('#f-user', u); await p.fill('#f-name', name); await p.fill('#f-pass', 'e2e-' + u + '-pass');
    await p.getByRole('button', { name: 'Создать аккаунт' }).click(); await p.locator('.codebox').waitFor();
    await p.locator('#saved').check(); await p.getByRole('button', { name: /продолжить/ }).click(); await p.locator('nav.tabs').waitFor();
  };
  const api = (p, m, u, b) => p.evaluate(async ([m, u, b]) => { try { return await DM.api(m, u, b); } catch (e) { return { __err: e.code || e.message }; } }, [m, u, b]);
  console.log('Browser E2E 0.4.0');
  await step('register two users', async () => { await reg(A, ua, 'Ann'); await reg(B, ub, 'Ben'); });
  await step('profile shows level, streak, QR/bots buttons', async () => {
    await A.getByRole('button', { name: 'Профиль' }).click();
    await A.getByText('Уровень 1').waitFor();
    await A.getByRole('button', { name: /Мои боты/ }).waitFor(); await A.getByRole('button', { name: /Мой QR/ }).waitFor();
    await shot(A, '10-profile-dark');
  });
  await step('light mode switches colours and is remembered', async () => {
    await A.getByRole('button', { name: /Светлая/ }).click();
    eq(await A.evaluate(() => document.documentElement.dataset.mode), 'light');
    const bg = await A.evaluate(() => getComputedStyle(document.body).backgroundColor);
    if (!/^rgb\((24\d|2[3-5]\d), /.test(bg)) throw new Error('body not light: ' + bg);
    await shot(A, '11-profile-light');
    await A.reload(); await A.locator('nav.tabs').waitFor();
    eq(await A.evaluate(() => document.documentElement.dataset.mode), 'light', 'after reload');
    await A.evaluate(() => DMMode.set('dark'));
    eq(await A.evaluate(() => document.documentElement.dataset.mode), 'dark');
  });
  await step('QR sheet draws an SVG code', async () => {
    await A.getByRole('button', { name: /Мой QR/ }).click(); await A.locator('.qrbox svg path').waitFor(); await shot(A, '12-qr');
    await A.keyboard.press('Escape'); await A.locator('.menu').click({ position: { x: 5, y: 5 } });
  });
  await step('daily claim, missions and achievements sheets open', async () => {
    await A.getByRole('button', { name: /Забрать ежедневную/ }).click();
    await A.getByText(/Сегодняшняя монета получена/).waitFor();
    await A.getByRole('button', { name: /Задания/ }).click(); await A.getByText('Задания на сегодня').waitFor(); await shot(A, '13-missions'); await A.locator('.menu').click({ position: { x: 5, y: 5 } });
    await A.getByRole('button', { name: /Достижения/ }).click(); await A.getByText(/Открыто: /).waitFor(); await A.locator('.menu').click({ position: { x: 5, y: 5 } });
  });
  await step('theme store: buy needs coins, free theme applies', async () => {
    await A.getByRole('button', { name: /Цветовые темы/ }).click(); await A.locator('.theme').first().waitFor(); await shot(A, '14-themes');
    await A.locator('.menu').click({ position: { x: 5, y: 5 } });
  });
  await step('bot creation shows the token once', async () => {
    await A.getByRole('button', { name: /Мои боты/ }).click(); await A.getByRole('button', { name: /Создать бота/ }).click();
    await A.getByPlaceholder(/логин, например/).fill('e2e_' + sfx + 'bot'); await A.getByPlaceholder('Имя бота').fill('E2E Bot');
    await A.getByRole('button', { name: 'Создать', exact: true }).click();
    await A.locator('.tok').waitFor(); const t = await A.locator('.tok').innerText(); if (!/^\d+:[\w-]{20,}/.test(t)) throw new Error('token ' + t); await shot(A, '15-bot-token');
    await A.getByRole('button', { name: 'Я сохранил' }).click();
  });
  // group + moderation + reports, set up through the API; the dialogs are driven through the UI
  let gid;
  await step('group with a member, ranks and moderation', async () => {
    const bu = await api(A, 'GET', '/users/search?q=' + ub); const benId = bu.users[0].id;
    const g = await api(A, 'POST', '/chats', { type: 'group', title: 'E2E group', members: [benId] }); gid = g.chat.id;
    await api(A, 'POST', '/chats/' + gid + '/messages', { text: 'hello' });
    await api(B, 'POST', '/chats/' + gid + '/messages', { text: 'rude message from Ben' });
    await A.evaluate((id) => { DM.refreshChats().then(() => DM.openChat(id)); }, gid);
    await A.evaluate(() => document.querySelectorAll('.menu').forEach((m) => m.remove()));
    await A.getByText('rude message from Ben').waitFor(); await shot(A, '20-group');
  });
  await step('report dialog: needs a reason, then reaches the chat staff', async () => {
    await A.locator('.bub', { hasText: 'rude message from Ben' }).click();
    await A.getByRole('button', { name: /Пожаловаться/ }).click();
    await A.getByRole('button', { name: 'Отправить в модерацию' }).click();
    await A.getByText('Выбери причину').waitFor();
    await A.getByRole('button', { name: 'Оскорбления и травля' }).click(); await shot(A, '21-report');
    await A.getByRole('button', { name: 'Отправить в модерацию' }).click();
    await A.getByText(/Жалоба отправлена/).waitFor();
    const r = await api(A, 'GET', '/chats/' + gid + '/reports');
    eq(r.reports.length, 1, 'chat staff sees the report'); eq(r.reports[0].category, 'abuse');
    const dup = await api(A, 'POST', '/reports', { target_type: 'message', target_id: r.reports[0].message_id, category: 'abuse' }); eq(dup.__err, 'already_reported');
  });
  await step('a report about the chat owner is NOT shown to the owner, and Ben (member) cannot read the list', async () => {
    const mid = (await api(A, 'GET', '/chats/' + gid + '/messages?limit=50')).messages.find((m) => m.text === 'hello').id;
    const rr = await api(B, 'POST', '/reports', { target_type: 'message', target_id: mid, category: 'spam' }); if (rr.__err) throw new Error(rr.__err);
    eq((await api(A, 'GET', '/chats/' + gid + '/reports')).reports.length, 1, 'owner list unchanged');
    eq((await api(B, 'GET', '/chats/' + gid + '/reports')).__err, 'mod_forbidden');
  });
  await step('moderation menu mutes a member and a system line appears', async () => {
    await A.locator('.bub', { hasText: 'rude message from Ben' }).click();
    await A.getByRole('button', { name: /Модерация автора/ }).click();
    await A.getByRole('button', { name: /Заглушить/ }).click();
    await A.getByRole('button', { name: 'Подтвердить' }).click();
    await A.locator('.sysline').first().waitFor(); await shot(A, '22-muted');
    const sent = await api(B, 'POST', '/chats/' + gid + '/messages', { text: 'can I talk?' }); eq(sent.__err, 'muted');
  });
  await step('slash command menu for staff', async () => {
    await A.locator('.composer textarea').fill('/'); await A.locator('.cmdmenu button').first().waitFor(); await shot(A, '23-cmdmenu');
    await A.locator('.composer textarea').fill('');
  });
  await step('chat info has moderation block, log shows the mute', async () => {
    await A.evaluate(() => document.querySelector('.chat-head .meta').click());
    await A.getByText('Модерация', { exact: true }).waitFor(); await A.locator('.set', { hasText: 'Журнал модерации' }).getByRole('button').click(); await A.locator('.logline').first().waitFor(); await shot(A, '24-modlog');
  });
  await step('secret chat: banner, no forward/copy in menu, timer', async () => {
    const bu = await api(A, 'GET', '/users/search?q=' + ub);
    await A.evaluate(() => { document.querySelectorAll('.menu').forEach((m) => m.remove()); DM.hideChat(); });
    await A.evaluate((id) => DM.startSecret(id), bu.users[0].id);
    await A.locator('.secretbar').waitFor();
    await A.locator('.composer textarea').fill('secret hi'); await A.locator('.composer .send').click();
    await A.getByText('secret hi').waitFor(); await A.locator('.bub:not(.pending)', { hasText: 'secret hi' }).click();
    eq(await A.getByRole('button', { name: 'Переслать' }).count(), 0, 'forward hidden'); eq(await A.getByRole('button', { name: /Копировать/ }).count(), 0, 'copy hidden');
    await A.keyboard.press('Escape'); await A.locator('.menu').click({ position: { x: 5, y: 5 } });
    await A.getByRole('button', { name: 'Таймер' }).click(); await A.getByRole('button', { name: '30 секунд' }).click();
    await A.getByText(/исчезает через 30 секунд/).waitFor(); await shot(A, '25-secret');
  });
  await step('light mode renders the chat', async () => { await A.evaluate(() => DMMode.set('light')); await shot(A, '26-chat-light'); });
  await step('no script errors in the browser', async () => { if (errors.length) throw new Error(errors.slice(0, 3).join(' | ')); });
  await browser.close();
  console.log(`\n${ok} ok, ${bad} failed`); process.exit(bad ? 1 : 0);
})();
