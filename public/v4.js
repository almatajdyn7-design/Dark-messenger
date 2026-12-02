'use strict';
// 0.4.0 screens: light/dark mode, themes, reports, moderation, bots, secret chats, level / streak / missions / achievements, status, DARK ID and QR.
(function () {
  const DM = window.DM, h = DM.h;

  /* ---------------------------------------------------------------- error texts */
  const MORE = {
    price_required: 'Короткий логин стоит монет: подтверди покупку', theme_locked: 'Эта тема ещё не куплена', already_owned: 'Уже куплено',
    already_reported: 'Ты уже отправил жалобу на это. Её рассматривают.', need_details: 'Опиши, что не так (минимум 5 символов)', bad_category: 'Выбери причину',
    report_self: 'На себя жаловаться нельзя', already_closed: 'Жалоба уже закрыта', bad_status: 'Неверный статус',
    owner_protected: 'OWNER заблокировать нельзя', mod_forbidden: 'У тебя нет прав модератора здесь', mod_forbidden_target: 'Этого участника ты трогать не можешь: он выше или равен тебе',
    mod_owner_only: 'Назначать и снимать модераторов и админов может только владелец', mod_self: 'С собой так нельзя', mod_already: 'Это уже сделано',
    mod_not_banned: 'Этот человек не в бане', mod_not_muted: 'Этот человек не заглушен', mod_bad_duration: 'Срок: например 30m, 2h, 7d, 2w', mod_bad_command: 'Неизвестная команда. Напиши /help',
    mod_target_not_found: 'Такого пользователя нет', mod_target_not_member: 'Он не участник этого чата', banned_from_chat: 'Тебя забанили в этом чате',
    slow_mode: 'Включён медленный режим: подожди перед следующим сообщением', muted: 'Тебя заглушили в этом чате', secret_no_forward: 'Из секретного чата пересылать нельзя',
    bad_bot_username: 'Имя бота: латиница, цифры, _, и обязательно заканчивается на «bot»', too_many_bots: 'Можно создать не больше 5 ботов', bot_no_contact: 'С ботом так нельзя',
    bad_qr: 'Это не QR DARK MESSENGER', not_done: 'Задание ещё не выполнено', bad_color: 'Неверный цвет', bad_ttl: 'Неверный срок', bad_emoji: 'Неверный смайл', bad_commands: 'Неверный список команд',
    bad_name: 'Укажи имя', too_short: 'Слишком коротко'
  };
  const baseErr = DM.errText;
  DM.errText = (e) => (e && MORE[e.code]) || baseErr(e);

  const ago = (ms) => { const s = Math.max(0, Math.round((ms - Date.now()) / 1000)); return s < 3600 ? Math.ceil(s / 60) + ' мин' : s < 86400 ? Math.round(s / 3600) + ' ч' : Math.round(s / 86400) + ' дн'; };
  const until = (t) => (t ? 'до ' + DM.fmtDate(t) + ' ' + DM.fmtTime(t) : 'навсегда');

  /* ---------------------------------------------------------------- theme + light/dark mode */
  DM.applyTheme = function () {
    const r = document.documentElement, me = DM.me;
    if (!me) return;
    const t = me.theme || 'dark_green';
    if (t === 'dark_green') { delete r.dataset.theme; if (me.accent && me.accent !== 'green') r.dataset.accent = me.accent; else delete r.dataset.accent; }
    else { r.dataset.theme = t; delete r.dataset.accent; }
  };
  const rs = DM.renderShell;
  DM.renderShell = function () { DM.applyTheme(); return rs.apply(this, arguments); };

  function modeSwitch() {
    const cur = window.DMMode.get();
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Режим' });
    [['auto', 'Авто'], ['light', '☀ Светлая'], ['dark', '☾ Чёрная']].forEach(([k, l]) => seg.appendChild(h('button', { type: 'button', class: cur === k ? 'on' : '', onclick: () => { window.DMMode.set(k); [...seg.children].forEach((b) => b.classList.remove('on')); seg.children[['auto', 'light', 'dark'].indexOf(k)].classList.add('on'); } }, l)));
    return seg;
  }

  DM.modeSwitch = modeSwitch;

  /* ---------------------------------------------------------------- reports ("Пожаловаться") */
  const CATS = [['spam', 'Спам'], ['abuse', 'Оскорбления и травля'], ['scam', 'Мошенничество'], ['violence', 'Насилие и угрозы'], ['adult', 'Контент 18+'], ['illegal', 'Запрещённый контент'], ['impersonation', 'Выдаёт себя за другого'], ['other', 'Другое']];
  DM.reportDialog = function (type, id, what, hint) {
    let cat = null;
    const chips = h('div', { class: 'chips wrap' }), err = h('div', { class: 'err' });
    const ta = h('textarea', { class: 'big', maxlength: 500, placeholder: 'Подробности: что именно произошло (до 500 символов)', 'aria-label': 'Подробности' });
    const draw = () => { DM.clear(chips); CATS.forEach(([k, l]) => chips.appendChild(h('button', { type: 'button', class: 'chip' + (cat === k ? ' on' : ''), onclick: () => { cat = k; draw(); } }, l))); };
    draw();
    const sh = DM.sheet('Пожаловаться: ' + what, h('div', { class: 'stack' },
      h('div', { class: 'sec' }, 'Причина'), chips, ta,
      h('p', { class: 'note' }, hint || 'Жалоба уйдёт в модерацию: администрации приложения и, если это сообщение в группе или канале, модераторам и админам этой группы. Имя отправителя жалобы видят только модераторы приложения.'),
      err,
      h('button', { class: 'btn solid block', type: 'button', onclick: async (e) => {
        if (!cat) { err.textContent = 'Выбери причину'; return; }
        e.target.disabled = true;
        try { await DM.post('/reports', { target_type: type, target_id: id, category: cat, details: ta.value.trim() }); sh.close(); DM.toast('Жалоба отправлена в модерацию. Решение придёт сюда.'); }
        catch (x) { err.textContent = DM.errText(x); e.target.disabled = false; }
      } }, 'Отправить в модерацию')));
  };

  const STATUS_RU = { open: 'на рассмотрении', resolved: 'принята мер', dismissed: 'отклонена' };
  DM.myReports = async function () {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Мои жалобы', box);
    try {
      const r = await DM.get('/reports/mine'); DM.clear(box);
      if (!r.reports.length) box.appendChild(h('p', { class: 'note' }, 'Ты ещё ни на кого не жаловался.'));
      r.reports.forEach((x) => box.appendChild(h('div', { class: 'repcard' }, h('div', null, h('b', null, '#' + x.id + ' · ' + x.label), ' · ', h('span', { class: x.status === 'open' ? 'rar-rare' : '' }, STATUS_RU[x.status] || x.status)),
        x.target ? h('small', null, 'на @' + x.target.username) : null, x.details ? h('div', { class: 'quote' }, x.details) : null,
        x.resolution ? h('div', null, 'Ответ модерации: ' + x.resolution) : null)));
    } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
  };

  // reports addressed to the staff of one chat
  DM.chatReports = async function (chatId, onChange) {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Жалобы в этом чате', box);
    const load = async () => {
      try {
        const r = await DM.get('/chats/' + chatId + '/reports'); DM.clear(box);
        if (!r.reports.length) box.appendChild(h('p', { class: 'note' }, 'Открытых жалоб нет.'));
        r.reports.forEach((x) => {
          const note = h('input', { type: 'text', maxlength: 300, placeholder: 'Ответ автору жалобы (необязательно)', 'aria-label': 'Ответ' });
          const close = (st) => async () => { try { await DM.post('/chats/' + chatId + '/reports/' + x.id, { status: st, note: note.value }); DM.toast('Готово'); onChange && onChange(); load(); } catch (e) { DM.toast(DM.errText(e)); } };
          box.appendChild(h('div', { class: 'repcard' }, h('div', null, h('b', null, '#' + x.id + ' · ' + x.label), x.target ? ' · на @' + x.target.username : ''),
            x.details ? h('div', null, 'Причина: ' + x.details) : null, x.text ? h('div', { class: 'quote' }, x.text) : null, !x.still_there ? h('small', null, 'Сообщение уже удалено') : null, note,
            h('div', { class: 'pickrow' }, h('button', { class: 'btn small', type: 'button', onclick: close('resolved') }, 'Принять меры'), h('button', { class: 'btn small', type: 'button', onclick: close('dismissed') }, 'Отклонить'),
              x.target ? h('button', { class: 'btn small', type: 'button', onclick: () => DM.userCard(x.target.id) }, 'Профиль') : null)));
        });
      } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    };
    load();
  };

  /* ---------------------------------------------------------------- moderation */
  const DUR = [['10m', '10 минут'], ['1h', '1 час'], ['1d', '1 день'], ['7d', '7 дней'], ['', 'Навсегда']];
  function askReason(title, withDuration, cb, foreverLabel) {
    let dur = withDuration ? '1d' : '';
    const chips = h('div', { class: 'chips wrap' });
    const reason = h('input', { type: 'text', maxlength: 200, placeholder: 'Причина (видна в журнале)', 'aria-label': 'Причина' });
    const err = h('div', { class: 'err' });
    const draw = () => { DM.clear(chips); DUR.forEach(([k, l]) => chips.appendChild(h('button', { type: 'button', class: 'chip' + (dur === k ? ' on' : ''), onclick: () => { dur = k; draw(); } }, k === '' && foreverLabel ? foreverLabel : l))); };
    draw();
    const sh = DM.sheet(title, h('div', { class: 'stack' }, withDuration ? chips : null, reason, err,
      h('button', { class: 'btn solid block', type: 'button', onclick: async () => { try { await cb(dur, reason.value.trim()); sh.close(); } catch (e) { err.textContent = DM.errText(e); } } }, 'Подтвердить')));
  }
  async function modDo(chatId, userId, action, extra) { return DM.post('/chats/' + chatId + '/mod', Object.assign({ action, user_id: userId }, extra || {})); }

  // menu of one member: everything a moderator can do. The server decides who is allowed to do what.
  DM.modMenu = function (c, u, after) {
    const me = c.my_role, staff = ['owner', 'admin', 'moderator'].includes(me);
    const run = (action, extra, msg) => async () => { try { await modDo(c.id, u.id, action, extra); DM.toast(msg); sh.close(); after && after(); } catch (e) { DM.toast(DM.errText(e)); } };
    const sh = DM.sheet(u.display_name, h('div', null,
      DM.option('Профиль', () => { sh.close(); DM.userCard(u.id); }),
      staff && u.role !== 'owner' ? DM.option('⚠ Предупреждение (3 = мут на сутки)', () => { sh.close(); askReason('Предупредить ' + u.display_name, false, async (d, r) => { await modDo(c.id, u.id, 'warn', { reason: r }); DM.toast('Предупреждение выдано'); after && after(); }); }) : null,
      staff && u.role !== 'owner' ? DM.option('Заглушить (мут)', () => { sh.close(); askReason('Мут: ' + u.display_name, true, async (d, r) => { await modDo(c.id, u.id, 'mute', { duration: d || undefined, reason: r }); DM.toast('Заглушён'); after && after(); }); }) : null,
      staff && u.role !== 'owner' ? DM.option('Снять мут', run('unmute', {}, 'Мут снят')) : null,
      staff && u.role !== 'owner' ? DM.option('Выгнать (можно вернуться)', () => { sh.close(); askReason('Выгнать ' + u.display_name, false, async (d, r) => { await modDo(c.id, u.id, 'kick', { reason: r }); DM.toast('Выгнан'); after && after(); }); }, 'bad') : null,
      staff && u.role !== 'owner' ? DM.option('Забанить', () => { sh.close(); askReason('Бан: ' + u.display_name, true, async (d, r) => { await modDo(c.id, u.id, 'ban', { duration: d || undefined, reason: r }); DM.toast('Забанен'); after && after(); }); }, 'bad') : null,
      me === 'owner' && u.role !== 'owner' ? DM.option(u.role === 'admin' ? 'Снять админа' : 'Сделать админом', run(u.role === 'admin' ? 'demote' : 'promote', { role: 'admin' }, 'Готово')) : null,
      me === 'owner' && u.role !== 'owner' && u.role !== 'admin' ? DM.option(u.role === 'moderator' ? 'Снять модератора' : 'Сделать модератором', run(u.role === 'moderator' ? 'demote' : 'promote', { role: 'moderator' }, 'Готово')) : null,
      DM.option('Пожаловаться на участника', () => { sh.close(); DM.reportDialog('user', u.id, '@' + u.username); })));
  };

  const ACT_RU = { kick: 'выгнал', ban: 'забанил', unban: 'разбанил', mute: 'заглушил', unmute: 'снял мут с', warn: 'предупредил', promote: 'повысил', demote: 'понизил', owner_join: 'зашёл как OWNER в', slow: 'медленный режим', report_resolved: 'принял жалобу', report_dismissed: 'отклонил жалобу', auto_mute: 'авто-мут (3 предупреждения)' };
  DM.modLog = async function (chatId) {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Журнал модерации', box);
    try {
      const r = await DM.get('/chats/' + chatId + '/modlog'); DM.clear(box);
      if (!r.log.length) box.appendChild(h('p', { class: 'note' }, 'Пока пусто.'));
      r.log.forEach((x) => box.appendChild(h('div', { class: 'logline' }, DM.fmtDate(x.created_at) + ' ' + DM.fmtTime(x.created_at) + ' · ' + (x.actor ? '@' + x.actor.username : 'система') + ' ' + (ACT_RU[x.action] || x.action) + (x.target ? ' @' + x.target.username : '') + (x.details ? ' — ' + x.details : ''))));
    } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
  };
  DM.restrictions = async function (chatId) {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Баны и муты', box);
    const load = async () => {
      try {
        const r = await DM.get('/chats/' + chatId + '/restrictions'); DM.clear(box);
        const part = (title, rows, action, btn) => {
          box.appendChild(h('div', { class: 'sec' }, title));
          if (!rows.length) box.appendChild(h('p', { class: 'note' }, 'Никого.'));
          rows.forEach((x) => x.user && box.appendChild(h('div', { class: 'set' }, h('span', null, '@' + x.user.username, h('small', null, until(x.until) + (x.reason ? ' · ' + x.reason : ''))),
            h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await modDo(chatId, x.user.id, action); load(); } catch (e) { DM.toast(DM.errText(e)); } } }, btn))));
        };
        part('Баны', r.bans, 'unban', 'Разбанить'); part('Муты', r.mutes, 'unmute', 'Снять мут');
      } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    };
    load();
  };
  DM.slowSheet = function (c, after) {
    const sh = DM.sheet('Медленный режим', h('div', null, h('p', { class: 'note' }, 'Обычные участники и модераторы смогут писать не чаще, чем раз в выбранное время. Админы и владелец — без ограничений.'),
      [[0, 'Выключить'], [10, '10 секунд'], [30, '30 секунд'], [60, '1 минута'], [300, '5 минут'], [3600, '1 час']].map(([s, l]) => DM.option(l + (c.slow_seconds === s || (!c.slow_seconds && s === 0) ? ' ✓' : ''), async () => {
        try { await DM.patch('/chats/' + c.id + '/slow', { seconds: s }); c.slow_seconds = s || null; sh.close(); DM.toast(s ? 'Включено: ' + l : 'Выключено'); after && after(); } catch (e) { DM.toast(DM.errText(e)); }
      }))));
  };
  const HELP = [['/warn @имя [причина]', 'предупредить'], ['/mute @имя 1h [причина]', 'заглушить (m, h, d, w)'], ['/unmute @имя', 'снять мут'], ['/kick @имя', 'выгнать'], ['/ban @имя 7d', 'забанить'], ['/unban @имя', 'разбанить'], ['/promote @имя admin|moderator', 'только владелец'], ['/demote @имя', 'только владелец'], ['/slow 30 · /slow off', 'медленный режим (админ+)'], ['/help', 'справка']];
  DM.modHelp = () => DM.sheet('Команды модерации', h('div', null, h('p', { class: 'note' }, 'Вместо @имя можно ответить на сообщение человека или написать #DARK_ID.'), HELP.map(([a, b]) => h('div', { class: 'kv' }, h('code', null, a), h('span', { style: 'color:var(--muted)' }, b)))));

  // the block that is added to the info sheet of a group or channel
  DM.chatStaffBlock = function (c, box, redraw) {
    const staff = ['owner', 'admin', 'moderator'].includes(c.my_role), adm = ['owner', 'admin'].includes(c.my_role);
    box.appendChild(h('div', { class: 'sec' }, 'Модерация'));
    const g = h('div', { class: 'group' });
    if (staff) {
      g.appendChild(h('div', { class: 'set' }, h('span', null, 'Жалобы'), h('button', { class: 'btn small', type: 'button', onclick: () => DM.chatReports(c.id) }, 'Открыть')));
      g.appendChild(h('div', { class: 'set' }, h('span', null, 'Журнал модерации'), h('button', { class: 'btn small', type: 'button', onclick: () => DM.modLog(c.id) }, 'Открыть')));
      g.appendChild(h('div', { class: 'set' }, h('span', null, 'Баны и муты'), h('button', { class: 'btn small', type: 'button', onclick: () => DM.restrictions(c.id) }, 'Открыть')));
      g.appendChild(h('div', { class: 'set' }, h('span', null, 'Команды'), h('button', { class: 'btn small', type: 'button', onclick: DM.modHelp }, '/help')));
    }
    if (adm) g.appendChild(h('div', { class: 'set' }, h('span', null, 'Медленный режим', h('small', null, c.slow_seconds ? 'раз в ' + c.slow_seconds + ' с' : 'выключен')), h('button', { class: 'btn small', type: 'button', onclick: () => DM.slowSheet(c, redraw) }, 'Изменить')));
    g.appendChild(h('div', { class: 'set' }, h('span', null, 'Пожаловаться на ' + (c.type === 'channel' ? 'канал' : 'группу')), h('button', { class: 'btn small danger', type: 'button', onclick: () => DM.reportDialog('chat', c.id, '«' + c.title + '»') }, 'Жалоба')));
    box.appendChild(g);
    if (c.bots && c.bots.length) { box.appendChild(h('div', { class: 'sec' }, 'Боты в чате')); c.bots.forEach((b) => box.appendChild(h('div', { class: 'set' }, h('span', null, b.display_name, h('small', null, '@' + b.username + ' · ' + ((b.commands || []).length ? b.commands.map((x) => '/' + x.command).join(' ') : 'без команд')))))); }
  };

  /* ---------------------------------------------------------------- command suggestions in the composer */
  document.addEventListener('input', (e) => {
    const V = DM.cur && DM.cur(); if (!V || e.target !== V.ta) return;
    let box = V.cmdbox;
    const t = V.ta.value, c = V.chat;
    const hide = () => { if (box) box.hidden = true; };
    if (!c || !/^\/\w*$/.test(t) || !V.composer.parentNode) return hide();
    const list = [];
    if (c.type !== 'dm' && ['owner', 'admin', 'moderator'].includes(c.my_role)) HELP.forEach(([a, b]) => list.push({ cmd: a.split(' ')[0].replace(' · /slow', ''), info: b, raw: a.split(' ')[0] }));
    (c.bots || (c.type === 'dm' && c.peer && c.peer.is_bot && c.peer.commands ? [{ username: c.peer.username, commands: c.peer.commands }] : [])).forEach((b) => (b.commands || []).forEach((x) => list.push({ cmd: '/' + x.command, info: x.description || ('@' + b.username), raw: '/' + x.command + (c.type !== 'dm' ? '@' + b.username : '') })));
    const q = t.toLowerCase(), items = list.filter((x) => x.cmd.toLowerCase().startsWith(q)).slice(0, 8);
    if (!items.length) return hide();
    if (!box) { box = V.cmdbox = h('div', { class: 'cmdmenu' }); V.composer.parentNode.insertBefore(box, V.composer); }
    DM.clear(box); box.hidden = false;
    items.forEach((x) => box.appendChild(h('button', { type: 'button', onclick: () => { V.ta.value = x.raw + ' '; box.hidden = true; V.ta.focus(); } }, h('b', null, x.cmd), h('small', null, x.info))));
  });

  /* ---------------------------------------------------------------- secret chats */
  const TTL = [[null, 'Не удалять'], [30, '30 секунд'], [300, '5 минут'], [3600, '1 час'], [86400, '1 день'], [604800, '1 неделя']];
  const ttlName = (s) => (TTL.find((x) => x[0] === s) || [0, s + ' с'])[1];
  DM.secureScreen = function (on) {
    try { const p = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SecureScreen; if (p) (on ? p.enable() : p.disable()).catch(() => {}); } catch (e) {}
  };
  DM.startSecret = async function (userId) {
    try { const r = await DM.post('/chats/secret', { user_id: userId }); await DM.refreshChats(); DM.openChat(r.chat.id); }
    catch (e) { DM.toast(DM.errText(e)); }
  };
  DM.ttlSheet = function (c, after) {
    const sh = DM.sheet('Исчезающие сообщения', h('div', null, h('p', { class: 'note' }, 'Время считается с момента отправки. Потом сообщение и файл удаляются с сервера и из чата у обоих.'),
      TTL.map(([s, l]) => DM.option(l + (c.ttl_seconds === s || (!c.ttl_seconds && s === null) ? ' ✓' : ''), async () => { try { await DM.patch('/chats/' + c.id + '/ttl', { ttl_seconds: s }); c.ttl_seconds = s; sh.close(); after && after(); } catch (e) { DM.toast(DM.errText(e)); } }))));
  };
  // called by chat.js whenever the header is drawn
  DM.onHeader = function (V, c) {
    let bar = V.secretBar;
    if (!c.secret) { if (bar) bar.hidden = true; DM.secureScreen(false); return; }
    DM.secureScreen(true);
    if (!bar) { bar = V.secretBar = h('div', { class: 'secretbar' }); const head = V.title.closest('.chat-head') || V.title.parentNode; head.parentNode.insertBefore(bar, head.nextSibling); }
    bar.hidden = false; DM.clear(bar);
    bar.appendChild(h('span', null, '🔒 Секретный чат · не пересылается · ' + (c.ttl_seconds ? 'исчезает через ' + ttlName(c.ttl_seconds) : 'таймер выключен')));
    bar.appendChild(h('button', { type: 'button', onclick: () => DM.ttlSheet(c, () => DM.refreshChatHeader()) }, 'Таймер'));
  };
  const hc = DM.hideChat;
  DM.hideChat = function () { DM.secureScreen(false); return hc.apply(this, arguments); };

  /* ---------------------------------------------------------------- DARK ID, QR */
  function qrSvg(text) {
    const q = window.qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(), NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 ' + n + ' ' + n); svg.setAttribute('shape-rendering', 'crispEdges'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'QR-код профиля');
    let d = ''; for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + c + ' ' + r + 'h1v1h-1z';
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('fill', '#000'); svg.appendChild(p);
    return svg;
  }
  const loadScript = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  DM.showQr = async function () {
    try {
      await (window.qrcode || loadScript('/vendor/qrcode.js'));
      const r = await DM.get('/me/qr');
      DM.sheet('Мой QR-профиль', h('div', { class: 'stack', style: 'align-items:center;text-align:center' }, h('div', { class: 'qrbox' }, qrSvg(r.payload)), h('b', null, 'DARK ID #' + r.dark_id), h('p', { class: 'note' }, 'Покажи этот код другу: он отсканирует его в разделе «Сканировать QR» и откроет твой профиль. В коде только твой публичный DARK ID, добавить в друзья можно только нажав кнопку.')));
    } catch (e) { DM.toast(DM.errText(e)); }
  };
  DM.scanQr = async function () {
    let stream, stop = false, sh;
    const done = () => { stop = true; if (stream) stream.getTracks().forEach((t) => t.stop()); };
    const video = h('video', { class: 'scanvid', playsinline: true, muted: true }), err = h('div', { class: 'err' });
    const manual = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'или введи DARK ID, например 1000042', 'aria-label': 'DARK ID' });
    const openId = async (v) => { try { const r = await DM.get('/users/by-dark-id/' + encodeURIComponent(v)); done(); sh.close(); DM.userCard(r.user.id); } catch (e) { err.textContent = DM.errText(e); } };
    sh = DM.sheet('Сканировать QR', h('div', { class: 'stack' }, video, err, h('div', { class: 'pickrow' }, manual, h('button', { class: 'btn small', type: 'button', onclick: () => { const v = manual.value.replace(/\D/g, ''); if (v) openId(v); } }, 'Найти'))), { onclose: done });
    try {
      await (window.jsQR || loadScript('/vendor/jsqr.js'));
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream; await video.play();
      const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
      const tick = async () => {
        if (stop) return;
        if (video.videoWidth) {
          cv.width = video.videoWidth; cv.height = video.videoHeight; cx.drawImage(video, 0, 0);
          const code = window.jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height);
          if (code && code.data) {
            try { const r = await DM.post('/qr/resolve', { payload: code.data }); done(); sh.close(); return DM.userCard(r.user.id); } catch (e) { err.textContent = DM.errText(e); }
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
        setTimeout(tick, 120);
      };
      tick();
    } catch (e) { err.textContent = 'Камера недоступна. Можно ввести DARK ID вручную.'; }
  };

  /* ---------------------------------------------------------------- level, streak, missions, achievements */
  const nice = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  DM.claimDaily = async function (after) {
    try {
      const r = await DM.post('/wallet/daily');
      if (DM.wallet) { DM.wallet.coins = r.coins; if (DM.wallet.daily) DM.wallet.daily.can_claim = false; DM.onWallet && DM.onWallet(); }
      DM.toast('+' + r.added + ' DARK' + (r.bonus ? ' (бонус за серию +' + r.bonus + ')' : '') + ' · серия ' + (r.streak && r.streak.current != null ? r.streak.current : r.streak) + ' дн.');
      after && after();
    } catch (e) { DM.toast(DM.errText(e)); }
  };
  DM.missionsSheet = async function () {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Задания на сегодня', box);
    const load = async () => {
      try {
        const r = await DM.get('/missions'); DM.clear(box);
        box.appendChild(h('p', { class: 'note' }, 'Обновятся через ' + ago(r.resets_at) + '. За каждое задание ещё +' + r.xp_reward + ' XP.'));
        r.missions.forEach((m) => box.appendChild(h('div', { class: 'card4' }, h('div', { style: 'display:flex;gap:10px;align-items:center' }, h('span', { style: 'font-size:24px' }, m.icon), h('div', { style: 'flex:1;min-width:0' }, h('b', null, m.name), h('small', { style: 'display:block;color:var(--muted)' }, m.descr + (m.once ? ' (один раз)' : ''))),
          m.claimed ? h('span', { class: 'pill mute' }, 'получено') : m.done ? h('button', { class: 'btn solid small', type: 'button', onclick: async () => { try { const x = await DM.post('/missions/' + m.code + '/claim'); DM.toast('+' + x.reward + ' DARK'); load(); } catch (e) { DM.toast(DM.errText(e)); } } }, '+' + m.reward) : h('span', { class: 'pill' }, '+' + m.reward)),
          h('div', { class: 'bar', style: 'margin-top:8px' }, h('i', { style: 'width:' + Math.round(100 * m.progress / m.target) + '%' })), h('small', { style: 'color:var(--muted)' }, m.progress + ' / ' + m.target))));
      } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    };
    load();
  };
  DM.achievementsSheet = async function () {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Достижения', box);
    try {
      const r = await DM.get('/achievements'); DM.clear(box);
      box.appendChild(h('p', { class: 'note' }, 'Открыто: ' + r.achievements.filter((a) => a.unlocked).length + ' из ' + r.achievements.length));
      box.appendChild(h('div', { class: 'grid2' }, r.achievements.map((a) => h('div', { class: 'ach' + (a.unlocked ? '' : ' lock') }, h('div', { class: 'i' }, a.icon), h('b', null, a.name), h('small', { style: 'color:var(--muted)' }, a.descr),
        a.unlocked ? h('small', { style: 'display:block;color:var(--accent)' }, 'получено') : h('div', null, h('div', { class: 'bar', style: 'margin:6px 0 2px' }, h('i', { style: 'width:' + Math.round(100 * a.progress / a.target) + '%' })), h('small', null, a.progress + ' / ' + a.target + (a.reward ? ' · +' + a.reward + ' DARK' : '')))))));
    } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
  };

  /* ---------------------------------------------------------------- themes */
  DM.themesSheet = async function () {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    let previewing = false;
    const sh = DM.sheet('Темы DARK', box, { onclose: () => { if (previewing) DM.applyTheme(); } });
    const draw = (themes) => {
      DM.clear(box);
      box.appendChild(h('div', { class: 'sec' }, 'Светлая или чёрная'));
      box.appendChild(modeSwitch());
      box.appendChild(h('div', { class: 'sec' }, 'Цветовые темы'));
      themes.forEach((t) => box.appendChild(h('div', { class: 'theme' + (t.active ? ' active' : '') },
        h('div', { class: 'sw', style: 'background:' + t.bg }, h('i', { style: 'background:' + t.accent })),
        h('div', { class: 'meta' }, h('b', null, t.name), h('small', { class: 'rar-' + t.rarity, style: 'display:block' }, t.rarity_label + (t.price ? ' · ' + t.price + ' DARK' : ' · бесплатно'))),
        h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
          h('button', { class: 'btn small', type: 'button', onclick: () => { previewing = true; document.documentElement.dataset.theme = t.id === 'dark_green' ? '' : t.id; if (t.id === 'dark_green') delete document.documentElement.dataset.theme; DM.toast('Предпросмотр. Закрой окно, чтобы вернуть свою тему.'); } }, 'Смотреть'),
          t.active ? h('span', { class: 'pill' }, 'включена') : t.owned ? h('button', { class: 'btn solid small', type: 'button', onclick: async () => { try { const r = await DM.post('/themes/' + t.id + '/apply'); DM.me.theme = r.theme; previewing = false; DM.applyTheme(); draw(r.themes); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Применить')
            : h('button', { class: 'btn solid small', type: 'button', onclick: () => DM.confirmSheet('Купить «' + t.name + '» за ' + t.price + ' DARK?', async () => { const r = await DM.post('/themes/' + t.id + '/buy'); if (DM.wallet) DM.wallet.coins = r.coins; DM.toast('Тема куплена'); draw(r.themes); }) }, 'Купить')))));
    };
    try { draw((await DM.get('/themes')).themes); } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
  };

  /* ---------------------------------------------------------------- status */
  const SCOL = { green: 'Зелёный', cyan: 'Циан', violet: 'Фиолетовый', amber: 'Янтарный', red: 'Красный', white: 'Белый' };
  DM.statusText = (u) => (u && u.status && (u.status.text || u.status.emoji) ? (u.status.emoji ? u.status.emoji + ' ' : '') + (u.status.text || '') : '');
  DM.statusLine = (u) => { const t = DM.statusText(u); return t ? h('div', { class: 'stcol-' + ((u.status && u.status.color) || 'green') }, t) : null; };
  DM.statusSheet = function () {
    const me = DM.me, cur = me.status || {};
    let color = cur.color || 'green', ttl = 24, photoId = null;
    const emoji = h('input', { type: 'text', value: cur.emoji || '', maxlength: 8, placeholder: '😎', style: 'width:70px;text-align:center', 'aria-label': 'Смайл' });
    const text = h('input', { type: 'text', value: cur.text || '', maxlength: 60, placeholder: 'Что у тебя нового?', 'aria-label': 'Текст статуса' });
    const err = h('div', { class: 'err' }), colors = h('div', { class: 'chips wrap' }), ttls = h('div', { class: 'chips wrap' }), pinfo = h('small', { style: 'color:var(--muted)' }, cur.has_photo ? 'Фото уже есть. Выбери новое, чтобы заменить.' : '');
    const drawC = () => { DM.clear(colors); Object.entries(SCOL).forEach(([k, l]) => colors.appendChild(h('button', { type: 'button', class: 'chip stcol-' + k + (color === k ? ' on' : ''), onclick: () => { color = k; drawC(); } }, l))); };
    const drawT = () => { DM.clear(ttls); [[1, '1 час'], [24, '24 часа'], [168, '7 дней'], [0, 'Без срока']].forEach(([k, l]) => ttls.appendChild(h('button', { type: 'button', class: 'chip' + (ttl === k ? ' on' : ''), onclick: () => { ttl = k; drawT(); } }, l))); };
    drawC(); drawT();
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async () => {
      const f = file.files[0]; file.value = ''; if (!f) return;
      try { const up = await DM.api('POST', '/files?name=' + encodeURIComponent(f.name), undefined, f); photoId = (up.file || up).id; pinfo.textContent = 'Фото выбрано: ' + f.name; } catch (e) { err.textContent = DM.errText(e); }
    } });
    const sh = DM.sheet('Мой DARK-статус', h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Статус видят только твои друзья.'), h('div', { class: 'pickrow' }, emoji, text), colors, h('div', { class: 'sec' }, 'Сколько показывать'), ttls,
      h('button', { class: 'btn block', type: 'button', onclick: () => file.click() }, '📷 Фото к статусу'), file, pinfo, err,
      h('button', { class: 'btn solid block', type: 'button', onclick: async () => { try { const r = await DM.put('/me/status', { text: text.value, emoji: emoji.value, color, ttl_hours: ttl, photo_file_id: photoId || undefined }); DM.me.status = r.user.status; sh.close(); DM.toast('Статус сохранён'); DM.route(); } catch (e) { err.textContent = DM.errText(e); } } }, 'Сохранить'),
      cur.text || cur.emoji || cur.has_photo ? h('button', { class: 'btn danger block', type: 'button', onclick: async () => { try { await DM.put('/me/status', { clear: true }); DM.me.status = null; sh.close(); DM.route(); } catch (e) { err.textContent = DM.errText(e); } } }, 'Убрать статус') : null));
  };

  /* ---------------------------------------------------------------- bots */
  DM.botsSheet = async function () {
    const box = h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Мои боты', box);
    const showToken = (title, token) => { const sh = DM.sheet(title, h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Токен показан один раз. Сохрани его и никому не отдавай: с ним можно писать от имени бота.'), h('div', { class: 'tok' }, token),
      h('button', { class: 'btn block', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(token); DM.toast('Скопировано'); } catch (e) { DM.toast('Выдели токен и скопируй вручную'); } } }, 'Скопировать'), h('button', { class: 'btn solid block', type: 'button', onclick: () => sh.close() }, 'Я сохранил'))); };
    const edit = (b) => {
      const name = h('input', { type: 'text', value: b.display_name, maxlength: 40 }), desc = h('input', { type: 'text', value: b.description || '', maxlength: 200, placeholder: 'Описание' });
      const cmds = h('textarea', { class: 'big', placeholder: 'Команды, по одной в строке:\nstart - Начать\nhelp - Помощь' }); cmds.value = (b.commands || []).map((x) => x.command + ' - ' + (x.description || '')).join('\n');
      const err = h('div', { class: 'err' });
      const sh = DM.sheet('@' + b.username, h('div', { class: 'stack' }, name, desc, cmds, err,
        h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
          const commands = cmds.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const m = /^\/?(\w+)\s*(?:[-—:]\s*(.*))?$/.exec(l); return m ? { command: m[1].toLowerCase(), description: (m[2] || '').trim() } : null; }).filter(Boolean);
          try { await DM.patch('/bots/' + b.id, { name: name.value, description: desc.value, commands }); sh.close(); load(); } catch (e) { err.textContent = DM.errText(e); } } }, 'Сохранить'),
        h('button', { class: 'btn block', type: 'button', onclick: () => DM.confirmSheet('Выпустить новый токен? Старый перестанет работать.', async () => { const r = await DM.post('/bots/' + b.id + '/token'); sh.close(); showToken('Новый токен @' + b.username, r.token); }) }, 'Новый токен'),
        h('button', { class: 'btn danger block', type: 'button', onclick: () => DM.confirmSheet('Удалить @' + b.username + '? Бот пропадёт из всех чатов.', async () => { await DM.del('/bots/' + b.id); sh.close(); load(); }) }, 'Удалить бота')));
    };
    const create = () => {
      const un = h('input', { type: 'text', maxlength: 24, placeholder: 'логин, например my_helper_bot', autocapitalize: 'none', 'aria-label': 'Логин бота' }), nm = h('input', { type: 'text', maxlength: 40, placeholder: 'Имя бота', 'aria-label': 'Имя бота' }), err = h('div', { class: 'err' });
      const sh = DM.sheet('Новый бот', h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Логин должен заканчиваться на «bot». Бот управляется программой по токену (инструкция в docs/BOTS.md), входить в аккаунт он не может.'), un, nm, err,
        h('button', { class: 'btn solid block', type: 'button', onclick: async () => { try { const r = await DM.post('/bots', { username: un.value, name: nm.value }); sh.close(); showToken('Токен @' + r.bot.username, r.token); load(); } catch (e) { err.textContent = DM.errText(e); } } }, 'Создать')));
    };
    async function load() {
      try {
        const r = await DM.get('/bots'); DM.clear(box);
        box.appendChild(h('p', { class: 'note' }, 'Бот — это программа с аккаунтом, как в Telegram. Добавь его в группу или напиши ему.'));
        r.bots.forEach((b) => box.appendChild(h('button', { class: 'row', type: 'button', onclick: () => edit(b) }, DM.avatar({ display_name: b.display_name, id: b.id, has_avatar: b.has_avatar }, 'sm'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, b.display_name), h('span', { class: 'botpill' }, 'BOT')), h('small', null, '@' + b.username + ' · команд: ' + (b.commands || []).length)))));
        if (r.bots.length < r.max) box.appendChild(h('button', { class: 'btn solid block', type: 'button', onclick: create }, '+ Создать бота (' + r.bots.length + '/' + r.max + ')'));
      } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    }
    load();
  };

  /* ---------------------------------------------------------------- profile hub */
  DM.profileExtras = async function (host) {
    const me = DM.me; if (me.support) return;
    const card = h('div', { class: 'card4' }, h('p', { class: 'note' }, 'Загрузка уровня…'));
    host.appendChild(card);
    let p;
    try { p = await DM.get('/me/progress'); } catch (e) { card.remove(); return; }
    const redraw = () => { DM.clear(card); build(); };
    const build = () => {
      const st = p.streak || {};
      card.appendChild(h('div', { class: 'lvl' }, h('div', { class: 'n' }, p.level), h('div', { style: 'flex:1;min-width:0' }, h('b', null, 'Уровень ' + p.level), h('div', { class: 'bar', style: 'margin:6px 0 3px' }, h('i', { style: 'width:' + Math.round(100 * (p.into || 0) / Math.max(1, p.need || 1)) + '%' })), h('small', { style: 'color:var(--muted)' }, nice(p.xp) + ' XP' + ' · до следующего ' + nice(Math.max(0, p.level_to - p.xp))))));
      card.appendChild(h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' }, h('span', { class: 'stat' }, '🔥 ' + (st.current || 0) + ' дн. подряд'), h('span', { class: 'stat' }, '🏆 рекорд ' + (st.best || 0)), h('span', { class: 'stat' }, '#' + p.dark_id), h('span', { class: 'stat' }, '🏅 ' + p.achievements.unlocked + '/' + p.achievements.total)));
      if (st.next_bonus) card.appendChild(h('small', { style: 'display:block;margin-top:6px;color:var(--muted)' }, 'Бонус за серию: ' + st.next_bonus.days + ' дн. → +' + st.next_bonus.coins + ' DARK'));
      card.appendChild(h('button', { class: 'btn solid block', type: 'button', style: 'margin-top:10px', disabled: !!st.claimed_today, onclick: () => DM.claimDaily(async () => { p = await DM.get('/me/progress'); redraw(); }) }, st.claimed_today ? 'Сегодняшняя монета получена' : 'Забрать ежедневную монету' + (st.at_risk ? ' (не потеряй серию!)' : '')));
      const bt = (l, fn) => h('button', { class: 'btn block', type: 'button', onclick: fn }, l);
      card.appendChild(h('div', { class: 'grid2', style: 'margin-top:8px' }, bt('📋 Задания', DM.missionsSheet), bt('🏅 Достижения', DM.achievementsSheet), bt('🎨 Темы', DM.themesSheet), bt('💬 Статус', DM.statusSheet), bt('▦ Мой QR', DM.showQr), bt('📷 Сканировать', DM.scanQr), bt('🤖 Мои боты', DM.botsSheet), bt('🚩 Мои жалобы', DM.myReports)));
    };
    DM.clear(card); build();
    // status line of the owner
    const sl = DM.statusLine(me); if (sl) card.insertBefore(h('div', { style: 'margin-bottom:8px' }, sl), card.firstChild);
  };

  // public profile extras inside the user card
  DM.userExtras = async function (box, u) {
    try {
      const r = await DM.get('/users/' + u.id + '/profile');
      const row = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;justify-content:center' }, h('span', { class: 'stat' }, 'Ур. ' + r.level.level), r.streak ? h('span', { class: 'stat' }, '🔥 ' + r.streak) : null, h('span', { class: 'stat' }, '#' + r.dark_id));
      box.appendChild(row);
      if (r.badges.length) box.appendChild(h('div', { style: 'text-align:center;font-size:22px', title: r.badges.map((b) => b.name).join(', ') }, r.badges.map((b) => b.icon).join(' ')));
      if (r.gifts.total) box.appendChild(h('small', { style: 'text-align:center;display:block;color:var(--muted)' }, 'Подарки: ' + r.gifts.total + ' · ' + ['legendary', 'epic', 'rare', 'common'].filter((k) => r.gifts.by_rarity[k]).map((k) => r.gifts.by_rarity[k] + ' ' + ({ legendary: 'легенд.', epic: 'эпич.', rare: 'редк.', common: 'обычн.' })[k]).join(', ')));
    } catch (e) {}
  };

  /* ---------------------------------------------------------------- websocket events */
  const W = DM.wsHandlers;
  W.reward = (d) => { if (d.kind === 'achievement') DM.toast('🏅 Достижение: ' + d.name + (d.coins ? ' · +' + d.coins + ' DARK' : '')); else if (d.kind === 'level') DM.toast('⬆ Новый уровень: ' + d.level); };
  W.report_new = (d) => { DM.toast('🚩 Новая жалоба: ' + (({ spam: 'спам', abuse: 'оскорбления', scam: 'мошенничество', violence: 'насилие', adult: '18+', illegal: 'запрещённое', impersonation: 'подмена', other: 'другое' })[d.category] || '')); };
  W.report_update = (d) => { if (d.chat_id == null) DM.toast('По твоей жалобе есть решение: ' + (STATUS_RU[d.status] || d.status) + '. Подробности в «Мои жалобы».'); };
})();
