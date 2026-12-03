'use strict';
// Browser check of the 0.5.0 screens. BASE_URL=http://127.0.0.1:3112  SHOTS=dir (optional)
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
  console.log('Browser E2E 0.5.0');
  let gid;
  await step('register two users, A creates a group with B', async () => {
    await reg(A, ua, 'Ann'); await reg(B, ub, 'Ben');
    const r = await api(A, 'POST', '/chats', { type: 'group', title: 'Team' + sfx, members: [] });
    gid = r.chat.id;
    const bid = await B.evaluate(() => DM.me.id);
    const add = await api(A, 'POST', '/chats/' + gid + '/members', { user_id: bid }); if (add.__err) throw new Error(add.__err);
    await A.evaluate(() => DM.refreshChats()); await B.evaluate(() => DM.refreshChats());
  });
  await step('folder: create from the UI and filter the chat list', async () => {
    await A.getByRole('button', { name: 'Чаты' }).first().click();
    await A.getByRole('button', { name: 'Управление папками' }).click();
    await A.getByRole('button', { name: '+ Новая папка' }).click();
    await A.getByPlaceholder('Название папки').fill('Работа');
    await A.locator('.sheet .chip', { hasText: 'Team' + sfx }).click();
    await A.getByRole('button', { name: 'Сохранить' }).click();
    await A.locator('.sheet').getByText('Работа').first().waitFor();
    await A.evaluate(() => document.querySelectorAll('.menu').forEach((m) => m.close && m.close()));
    await A.locator('.fbar .chip', { hasText: 'Работа' }).click();
    await A.locator('.row', { hasText: 'Team' + sfx }).waitFor(); await shot(A, '20-folder');
  });
  await step('poll: A creates in the group, B votes, A sees live result', async () => {
    await A.evaluate((id) => DM.openChat(id), gid); await B.evaluate((id) => DM.openChat(id), gid);
    await A.getByRole('button', { name: 'Прикрепить' }).click(); await A.getByRole('button', { name: /Опрос/ }).click();
    await A.getByPlaceholder('Вопрос').fill('Что едим?');
    const ins = A.locator('.sheet input[aria-label=Вариант]'); await ins.nth(0).fill('Пицца'); await ins.nth(1).fill('Суши');
    await A.getByRole('button', { name: 'Создать опрос' }).click();
    await B.locator('.poll').waitFor(); await B.locator('.popt', { hasText: 'Суши' }).click();
    await A.locator('.poll .popt', { hasText: 'Пицца' }).click(); await A.locator('.poll .popt', { hasText: 'Суши' }).getByText(/1 · 50%/).waitFor(); await shot(A, '21-poll');
  });
  await step('favourites: save a message from the menu, see it in the screen', async () => {
    await api(A, 'POST', '/chats/' + gid + '/messages', { text: 'важная ссылка https://example.org/x' });
    await A.locator('.bub', { hasText: 'важная ссылка' }).last().click();
    await A.getByRole('button', { name: /В избранное/ }).click(); await A.getByText(/Сохранено в избранное|Уже в избранном/).waitFor();
    await A.evaluate(() => DM.savedScreen()); await A.locator('.saved', { hasText: 'важная ссылка' }).waitFor(); await shot(A, '22-saved');
    await A.evaluate(() => document.querySelectorAll('.menu').forEach((m) => m.close && m.close()));
  });
  await step('schedule: sheet queues a message and lists it', async () => {
    await A.getByRole('button', { name: 'Прикрепить' }).click(); await A.getByRole('button', { name: /Отправить позже/ }).click();
    await A.locator('.sheet textarea').fill('Позже привет'); await A.getByRole('button', { name: '+10 мин' }).click();
    await A.getByRole('button', { name: 'Запланировать' }).click(); await A.getByText(/Запланировано на/).waitFor();
    await A.getByRole('button', { name: 'Прикрепить' }).click(); await A.getByRole('button', { name: /Отложенные в этом чате/ }).click();
    await A.locator('.sheet .row', { hasText: 'Позже привет' }).waitFor(); await shot(A, '23-scheduled');
    await A.evaluate(() => document.querySelectorAll('.menu').forEach((m) => m.close && m.close()));
  });
  await step('chat settings: mute and wallpaper apply', async () => {
    await api(A, 'PUT', '/chats/' + gid + '/prefs', { mute: '1h', wallpaper: 'preset:grid' });
    await A.waitForFunction(() => DM.cur() && DM.cur().box.classList.contains('wp-grid'));
    eq(await A.evaluate((id) => DM.chatQuiet({ chat_id: id, text: 'hi' }), gid), true);
    await shot(A, '24-wallpaper');
  });
  await step('support: user opens a ticket in the UI', async () => {
    await A.evaluate(() => { location.hash = '#/profile'; });
    await A.getByRole('button', { name: /Поддержка/ }).click(); await A.getByRole('button', { name: '+ Новое обращение' }).click();
    await A.getByPlaceholder('Тема').fill('Не работает звонок'); await A.getByPlaceholder('Опиши, что случилось').fill('Не слышно собеседника');
    await A.getByRole('button', { name: 'Отправить', exact: true }).click(); await A.getByText('Не слышно собеседника').waitFor(); await shot(A, '25-ticket');
  });
  await step('no page errors', async () => { if (errors.length) throw new Error(errors.slice(0, 3).join(' | ')); });
  await browser.close();
  console.log('\n' + ok + ' ok, ' + bad + ' failed'); process.exit(bad ? 1 : 0);
})();
