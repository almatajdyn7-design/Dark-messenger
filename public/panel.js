'use strict';
// Owner Panel and DARK CLIENT tools. Every action is checked again by the server; this file only decides what to show.
(function () {
  const DM = window.DM, h = DM.h;

  const SECTIONS = [
    { id: 'dashboard', label: 'Dashboard', perm: 'panel.view' },
    { id: 'users', label: 'Users', perm: 'users.manage' },
    { id: 'ranks', label: 'Ranks', perm: 'users.manage' },
    { id: 'owner2', label: 'Owner 2', perm: '*' },
    { id: 'darkclient', label: 'DARK CLIENT', perm: 'dark_client' },
    { id: 'ai', label: 'DARK AI', perm: 'dark_ai' },
    { id: 'security', label: 'Security', perm: 'security_reports' },
    { id: 'reports', label: 'Reports', perm: 'reports.manage' },
    { id: 'bugs', label: 'Bug Reports', perm: 'bug_reports' },
    { id: 'stats', label: 'Statistics', perm: 'stats' },
    { id: 'groups', label: 'Groups', perm: 'groups.manage', type: 'group' },
    { id: 'channels', label: 'Channels', perm: 'groups.manage', type: 'channel' },
    { id: 'settings', label: 'App Settings', perm: '*' },
    { id: 'updates', label: 'Updates', perm: '*' },
    { id: 'gifts', label: 'Подарки', perm: 'gifts.manage' },
    { id: 'logs', label: 'Logs', perm: 'security_reports' }
  ];
  const RANK_INFO = [
    ['OWNER', 'Главный владелец. Полный контроль. Получить этот ранг через регистрацию, профиль или API нельзя.'],
    ['OWNER2', 'Второй владелец. Права выдаёт только Owner: DARK AI, отчёты безопасности, баги, статистика, режим поддержки.'],
    ['DARK_CLIENT', 'Аккаунты DARK CLIENT: панель, DARK AI, отчёты безопасности, баги.'],
    ['ADMIN', 'Пользователи, жалобы, группы, модерация. Без системных настроек Owner.'],
    ['MODERATOR', 'Жалобы и удаление сообщений.'],
    ['VIP', 'Оформление профиля и дополнительные цвета. Права не меняет.'],
    ['USER', 'Обычный пользователь.']
  ];
  const OWNER2_PERMS = [['dark_ai', 'DARK AI'], ['security_reports', 'Отчёты безопасности и логи'], ['bug_reports', 'Баги'], ['stats', 'Статистика'], ['dark_client', 'Панель DARK CLIENT'], ['support_login', 'Режим поддержки (вход к пользователю с его кодом)']];

  const ago = (ms) => DM.fmtDate(ms) + ' ' + DM.fmtTime(ms);
  const wrap = (e) => e;

  DM.renderPanel = function (main, title, hash) {
    title.textContent = 'Панель';
    const avail = SECTIONS.filter((s) => DM.has(s.perm));
    let cur = (hash.split('/')[1]) || 'dashboard';
    if (!avail.some((s) => s.id === cur)) cur = avail[0] && avail[0].id;
    const body = h('div');
    main.appendChild(h('div', { class: 'ptabs', role: 'tablist' }, avail.map((s) => h('button', { type: 'button', 'aria-pressed': String(s.id === cur), onclick: () => { location.hash = '#/panel/' + s.id; } }, s.label))));
    main.appendChild(body);
    const sec = SECTIONS.find((s) => s.id === cur);
    if (!sec) return body.appendChild(h('p', { class: 'note' }, 'Нет доступных разделов.'));
    const fn = VIEWS[cur];
    Promise.resolve(fn(body, sec)).catch((e) => { DM.clear(body).appendChild(h('p', { class: 'err' }, DM.errText(e))); });
  };

  const VIEWS = {};

  /* ---- Dashboard ---- */
  VIEWS.dashboard = async (b) => {
    const d = await DM.get('/panel/dashboard');
    const st = (n, l) => h('div', { class: 'stat' }, h('b', null, n), h('span', null, l));
    b.appendChild(h('div', { class: 'cards' }, st(d.users, 'Пользователей'), st(d.online, 'Сейчас онлайн'), st(d.messages_24h, 'Сообщений за 24 ч'), st(d.open_reports, 'Открытых жалоб'), st(d.open_bugs, 'Открытых багов'), st(d.banned, 'Заблокировано')));
    b.appendChild(h('p', { class: 'note' }, 'Версия сервера ' + d.version + '. Ты вошёл как ' + DM.me.rank_label + '.'));
  };

  /* ---- Users ---- */
  VIEWS.users = async (b) => {
    const q = h('input', { type: 'search', placeholder: 'Имя или @логин', 'aria-label': 'Поиск пользователей' });
    const rank = h('select', { 'aria-label': 'Ранг' }, h('option', { value: '' }, 'Все ранги'), RANK_INFO.map(([r]) => h('option', { value: r }, r)));
    const list = h('div');
    b.appendChild(h('div', { style: 'display:flex;gap:8px;margin-bottom:8px' }, q, rank)); b.appendChild(list);
    const load = async () => {
      const r = await DM.get('/panel/users?q=' + encodeURIComponent(q.value.trim()) + (rank.value ? '&rank=' + rank.value : ''));
      DM.clear(list);
      r.users.forEach((u) => list.appendChild(h('button', { class: 'row', type: 'button', onclick: () => userSheet(u.id, load) }, DM.avatar(u, 'sm'),
        h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, u.display_name), DM.rankPill(u), u.banned ? h('span', { class: 'rank', style: 'color:var(--bad)' }, 'BAN') : null), h('small', null, '@' + u.username + ' · с ' + DM.fmtDate(u.created_at))))));
      if (!r.users.length) list.appendChild(h('p', { class: 'note' }, 'Никого не найдено.'));
    };
    let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); }); rank.addEventListener('change', load);
    await load();
  };

  async function userSheet(id, reload) {
    const d = await DM.get('/panel/users/' + id).catch((e) => { DM.toast(DM.errText(e)); });
    if (!d) return;
    const u = d.user, isOwner = DM.me.perms.includes('*');
    const content = h('div', { class: 'stack' });
    const sh = DM.sheet(u.display_name + ' · @' + u.username, content);
    const done = async () => { sh.close(); reload && reload(); };
    const guard = (fn) => async () => { try { await fn(); } catch (e) { DM.toast(DM.errText(e)); } };
    const rankSel = h('select', { 'aria-label': 'Новый ранг' }, (isOwner ? RANK_INFO.map((r) => r[0]).filter((r) => r !== 'OWNER') : ['USER', 'VIP']).map((r) => h('option', { value: r, selected: r === u.rank }, r)));
    const reason = h('input', { type: 'text', placeholder: 'Причина блокировки', maxlength: 200, 'aria-label': 'Причина' });
    content.appendChild(h('p', { class: 'note' }, 'Ранг: ' + u.rank_label + ' · сессий: ' + d.sessions.length + ' · чатов: ' + d.chats + ' · жалоб: ' + d.reports_against + ' · последний вход: ' + ago(u.last_seen_real) + (u.banned ? ' · ЗАБЛОКИРОВАН: ' + u.ban_reason : '')));
    if (u.rank !== 'OWNER') {
      content.appendChild(h('div', { style: 'display:flex;gap:8px' }, rankSel, h('button', { class: 'btn', type: 'button', onclick: guard(async () => { await DM.post('/panel/users/' + id + '/rank', { rank: rankSel.value }); DM.toast('Ранг изменён'); done(); }) }, 'Выдать ранг')));
      content.appendChild(reason);
      content.appendChild(h('button', { class: 'btn danger block', type: 'button', onclick: guard(async () => { await DM.post('/panel/users/' + id + '/ban', { banned: !u.banned, reason: reason.value }); DM.toast(u.banned ? 'Разблокирован' : 'Заблокирован'); done(); }) }, u.banned ? 'Разблокировать' : 'Заблокировать'));
      content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: guard(async () => { await DM.post('/panel/users/' + id + '/revoke-sessions'); DM.toast('Все устройства отключены'); done(); }) }, 'Отключить все устройства'));
    }
    if (isOwner && u.rank !== 'OWNER') content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => DM.confirmSheet('Выдать новый код восстановления? Старый перестанет работать, пользователь будет разлогинен. Передай код только самому владельцу аккаунта.', async () => {
      const r = await DM.post('/panel/users/' + id + '/reset-recovery'); DM.sheet('Новый код восстановления', h('div', { class: 'stack' }, h('div', { class: 'codebox' }, r.recovery_code), h('p', { class: 'note' }, 'Показан один раз.')));
    }) }, 'Сбросить код восстановления'));
    if (d.log.length) { content.appendChild(h('div', { class: 'sec' }, 'Последние действия')); d.log.forEach((l) => content.appendChild(h('div', { class: 'logline' }, h('em', null, l.action), ' ' + (l.actor_name || '') + ' ' + (l.details || '') + ' · ' + ago(l.created_at)))); }
  }

  /* ---- Ranks ---- */
  VIEWS.ranks = async (b) => {
    let counts = {}; try { (await DM.get('/panel/stats')).ranks.forEach((r) => { counts[r.rank] = r.n; }); } catch (e) {}
    b.appendChild(h('div', { class: 'group' }, RANK_INFO.map(([r, t]) => h('div', { class: 'set' }, h('span', null, h('span', { class: 'rank ' + r }, r.replace('OWNER2', 'OWNER 2').replace('_', ' ')), h('small', { style: 'margin-top:4px' }, t)), h('span', { class: 'pill mute' }, counts[r] || 0)))));
    b.appendChild(h('p', { class: 'note' }, 'Ранги выдаются только на сервере. Изменить их через регистрацию, профиль, локальные данные или API нельзя. Выдавай ранги в разделе Users.'));
  };

  /* ---- Owner 2 ---- */
  VIEWS.owner2 = async (b) => {
    const r = await DM.get('/panel/users?rank=OWNER2');
    if (!r.users.length) b.appendChild(h('p', { class: 'note' }, 'Owner 2 пока нет. Открой Users, выбери аккаунт и выдай ранг OWNER2. Потом вернись сюда и включи нужные права.'));
    r.users.forEach((u) => {
      const perms = new Set(u.owner2_perms || []);
      const err = h('div', { class: 'err' });
      b.appendChild(h('div', { class: 'group' }, h('div', { class: 'set' }, h('b', null, u.display_name + ' (@' + u.username + ')')),
        OWNER2_PERMS.map(([k, l]) => { const sw = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(perms.has(k)), 'aria-label': l, onclick: async () => {
          const on = sw.getAttribute('aria-checked') !== 'true'; const next = new Set(perms); on ? next.add(k) : next.delete(k);
          try { await DM.post('/panel/owner2/' + u.id, { perms: [...next] }); on ? perms.add(k) : perms.delete(k); sw.setAttribute('aria-checked', String(on)); } catch (e) { DM.toast(DM.errText(e)); }
        } }); return h('div', { class: 'set' }, h('span', null, l), sw); }), err));
    });
  };

  /* ---- DARK CLIENT ---- */
  VIEWS.darkclient = async (b) => {
    b.appendChild(h('div', { class: 'cards' }, [['🛡️', 'AI Security', 'Отчёт безопасности', 'security'], ['💻', 'AI Developer', 'Анализ кода', 'ai'], ['🐛', 'Bug Finder', 'Баги и ошибки', 'bugs'], ['📊', 'Reports', 'Логи и отчёты', 'logs']]
      .filter((c) => SECTIONS.find((s) => s.id === c[3] && DM.has(s.perm)))
      .map(([i, n, d, to]) => h('button', { class: 'card', type: 'button', onclick: () => { location.hash = '#/panel/' + to; } }, h('b', null, i + ' ' + n), h('span', null, d)))));
    if (DM.has('support_login')) {
      const u = h('input', { type: 'text', placeholder: 'Логин пользователя', autocapitalize: 'none', 'aria-label': 'Логин' });
      const c = h('input', { type: 'text', placeholder: 'Код от пользователя (6 цифр)', inputmode: 'numeric', 'aria-label': 'Код' });
      const err = h('div', { class: 'err' });
      b.appendChild(h('div', { class: 'sec' }, 'Режим поддержки'));
      b.appendChild(h('div', { class: 'group' }, h('div', { class: 'stack', style: 'padding:12px 0' },
        h('p', { class: 'note', style: 'margin:0' }, 'Пользователь сам создаёт код в Профиль → Доступ для поддержки. Сессия длится 30 минут. Ты видишь профиль и устройства. Сообщения, контакты и пароль недоступны. Всё пишется в Audit Log.'), u, c, err,
        h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
          try { await DM.post('/support/start', { username: u.value, code: c.value }); DM.toast('Режим поддержки включён'); location.hash = '#/profile'; DM.start(); } catch (e) { err.textContent = DM.errText(e); }
        } }, 'Войти в режиме поддержки'))));
    }
    b.appendChild(h('div', { class: 'sec' }, 'Инструменты разработчика'));
    const cfg = await DM.get('/config');
    b.appendChild(h('div', { class: 'group' },
      h('div', { class: 'set' }, h('span', null, 'Версия сервера'), h('span', { class: 'pill mute' }, cfg.app_version)),
      h('div', { class: 'set' }, h('span', null, 'Мин. версия клиента'), h('span', { class: 'pill mute' }, cfg.min_version)),
      h('div', { class: 'set' }, h('span', null, 'Регистрация'), h('span', { class: 'pill mute' }, cfg.registration_open ? 'открыта' : 'закрыта'))));
  };

  /* ---- Security report ---- */
  function renderScan(into, scan) {
    DM.clear(into);
    into.appendChild(h('div', { class: 'rep' }, h('h2', null, 'Security Report'),
      scan.items.map((i) => h('div', { class: 'st' }, h('i', { class: i.status }), h('div', null, i.title, h('small', null, i.detail)))),
      h('div', { style: 'border-top:1px solid var(--line);padding-top:10px;color:var(--muted)' }, h('b', { style: 'color:var(--fg)' }, 'Рекомендация: '), scan.recommendation),
      h('small', { style: 'color:var(--muted)' }, 'Создан ' + ago(scan.generated_at) + '. Отчёт только описывает состояние. Права и защиту ИИ не меняет.')));
  }
  VIEWS.security = async (b) => {
    const out = h('div');
    b.appendChild(h('button', { class: 'btn solid block', type: 'button', onclick: async () => { try { renderScan(out, await DM.get('/panel/security-scan')); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Запустить проверку'));
    b.appendChild(out);
    renderScan(out, await DM.get('/panel/security-scan'));
  };

  /* ---- DARK AI ---- */
  VIEWS.ai = async (b) => {
    const st = await DM.get('/panel/ai/status');
    b.appendChild(h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-top:4px' }, h('h2', { style: 'margin:0;color:var(--accent);font-size:26px' }, 'DARK AI'), h('span', { class: 'pill' + (st.llm ? '' : ' mute') }, st.llm ? 'ONLINE' : 'ИИ не подключён')));
    b.appendChild(h('p', { style: 'color:var(--muted);font-size:18px;margin:12px 0' }, 'Что нужно проверить?'));
    const out = h('div'), chat = h('div', { class: 'stack', style: 'margin-top:12px' });
    const input = h('input', { type: 'text', placeholder: 'Например: Проверь безопасность регистрации и входа', maxlength: 2000, 'aria-label': 'Вопрос для DARK AI' });
    const ask = async (prompt) => {
      if (!prompt.trim()) return;
      chat.appendChild(h('div', { class: 'rep', style: 'margin:0' }, h('small', { style: 'color:var(--muted)' }, 'Ты'), prompt));
      const ans = h('div', { class: 'rep', style: 'margin:0;white-space:pre-wrap' }, h('small', { style: 'color:var(--accent)' }, 'DARK AI'), '…'); chat.appendChild(ans);
      try { const r = await DM.post('/panel/ai', { prompt }); ans.lastChild.textContent = r.answer; ans.appendChild(h('small', { style: 'color:var(--muted)' }, 'ИИ только предлагает. Любое изменение прав, защиты или пользователей подтверждаешь ты.')); }
      catch (e) { ans.lastChild.textContent = DM.errText(e); }
      input.value = '';
    };
    const CARDS = [['🛡️', 'Security', 'Проверка безопасности', async () => { try { renderScan(out, await DM.get('/panel/security-scan')); } catch (e) { DM.toast(DM.errText(e)); } }],
      ['💻', 'Code', 'Анализ кода', () => { DM.clear(out); input.placeholder = 'Вставь код (до 2000 символов) и вопрос'; input.focus(); }],
      ['🐛', 'Bugs', 'Поиск ошибок', () => ask('Проанализируй открытые баги и ошибки сервера и назови вероятные причины.')],
      ['⚙️', 'Improve', 'Улучшение приложения', () => ask('Предложи 5 улучшений безопасности и удобства DARK MESSENGER по этим данным.')]];
    b.appendChild(h('div', { class: 'cards' }, CARDS.map(([i, n, d, fn]) => h('button', { class: 'card', type: 'button', onclick: fn }, h('b', null, i + ' ' + n), h('span', null, d)))));
    b.appendChild(out); b.appendChild(chat);
    b.appendChild(h('form', { style: 'display:flex;gap:8px;margin-top:12px', onsubmit: (e) => { e.preventDefault(); ask(input.value); } }, input, h('button', { class: 'btn', type: 'submit' }, 'Спросить')));
    b.appendChild(h('p', { class: 'note' }, st.llm ? 'ИИ получает только сводные отчёты и ошибки. Личные сообщения и пароли он не видит.' : 'Карточка Security работает без ИИ: это настоящая проверка сервера. Для ответов ИИ задай переменную ANTHROPIC_API_KEY на сервере.'));
  };

  /* ---- Reports ---- */
  VIEWS.reports = async (b) => {
    const r = await DM.get('/panel/reports');
    if (!r.reports.length) b.appendChild(h('p', { class: 'note' }, 'Жалоб нет.'));
    r.reports.forEach((x) => {
      const note = h('input', { type: 'text', maxlength: 300, placeholder: 'Ответ автору жалобы (необязательно)', 'aria-label': 'Ответ' });
      const close = (st) => async () => { try { await DM.post('/panel/reports/' + x.id, { status: st, note: note.value }); DM.route(); } catch (e) { DM.toast(DM.errText(e)); } };
      b.appendChild(h('div', { class: 'rep' },
        h('div', null, h('b', null, '#' + x.id + ' · ' + (x.label || '') + ' · ' + x.status), ' · от @' + x.reporter + (x.target ? ' на @' + x.target.username : '') + (x.chat ? ' · чат «' + x.chat.title + '»' : '')),
        x.details ? h('div', null, 'Подробности: ' + x.details) : (x.reason ? h('div', null, x.reason) : null),
        x.message_text || x.snapshot ? h('div', { class: 'logline' }, x.message_text || x.snapshot) : null,
        x.status !== 'open' ? h('small', null, 'Закрыл @' + (x.resolved_by || '?') + (x.resolution ? ': ' + x.resolution : '')) : note,
        x.status === 'open' ? h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
          h('button', { class: 'btn small', type: 'button', onclick: close('resolved') }, 'Решено'),
          h('button', { class: 'btn small', type: 'button', onclick: close('dismissed') }, 'Отклонить'),
          x.message_id && DM.has('messages.delete') && x.message_text ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => { try { await DM.del('/panel/messages/' + x.message_id); DM.toast('Сообщение удалено'); DM.route(); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Удалить сообщение') : null) : null));
    });
  };

  /* ---- Bugs ---- */
  VIEWS.bugs = async (b) => {
    const r = await DM.get('/panel/bugs');
    b.appendChild(h('div', { class: 'sec' }, 'Отчёты пользователей'));
    if (!r.bugs.length) b.appendChild(h('p', { class: 'note' }, 'Отчётов нет.'));
    r.bugs.forEach((x) => b.appendChild(h('div', { class: 'rep' }, h('div', null, h('b', null, '#' + x.id + ' · ' + x.status), ' · @' + x.username + ' · ' + ago(x.created_at)), h('div', null, x.text),
      h('div', { style: 'display:flex;gap:8px' }, ['fixed', 'wontfix', 'open'].filter((s) => s !== x.status).map((s) => h('button', { class: 'btn small', type: 'button', onclick: async () => { await DM.post('/panel/bugs/' + x.id, { status: s }); DM.route(); } }, { fixed: 'Исправлено', wontfix: 'Не будем', open: 'Открыть' }[s]))))));
    b.appendChild(h('div', { class: 'sec' }, 'Ошибки сервера за 7 дней'));
    if (!r.errors.length) b.appendChild(h('p', { class: 'note' }, 'Ошибок нет.'));
    r.errors.forEach((e) => b.appendChild(h('div', { class: 'logline' }, h('em', null, e.n + '×'), ' ' + e.route + ' — ' + e.message + ' · ' + ago(e.last))));
  };

  /* ---- Statistics ---- */
  VIEWS.stats = async (b) => {
    const s = await DM.get('/panel/stats');
    const bars = (key, label) => { const max = Math.max(1, ...s.days.map((d) => d[key])); return h('div', { class: 'rep' }, h('h2', null, label), h('div', { class: 'bars' }, s.days.map((d) => h('div', null, h('span', null, d[key]), h('i', { style: 'height:' + Math.round(d[key] / max * 70) + 'px' }), h('span', null, d.day.slice(8))))));
    };
    b.appendChild(h('div', { class: 'cards' }, h('div', { class: 'stat' }, h('b', null, s.users), h('span', null, 'Пользователей')), h('div', { class: 'stat' }, h('b', null, s.messages), h('span', null, 'Сообщений')),
      h('div', { class: 'stat' }, h('b', null, s.files.n), h('span', null, 'Файлов · ' + DM.size(s.files.bytes))), h('div', { class: 'stat' }, h('b', null, s.chats.map((c) => c.type[0] + ':' + c.n).join(' ')), h('span', null, 'dm / group / channel'))));
    b.appendChild(bars('messages', 'Сообщения за 7 дней')); b.appendChild(bars('new_users', 'Новые пользователи за 7 дней'));
  };

  /* ---- Groups / Channels ---- */
  VIEWS.groups = VIEWS.channels = async (b, sec) => {
    const r = await DM.get('/panel/chats?type=' + sec.type);
    if (!r.chats.length) b.appendChild(h('p', { class: 'note' }, 'Пока нет.'));
    r.chats.forEach((c) => b.appendChild(h('div', { class: 'row' }, DM.avatar({ display_name: c.title }, 'sm'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, c.title)), h('small', null, (c.handle ? '@' + c.handle + ' · ' : '') + c.members + ' уч. · ' + c.messages + ' сообщ. · владелец @' + c.owner)),
      h('button', { class: 'btn small danger', type: 'button', onclick: () => DM.confirmSheet('Удалить «' + c.title + '» для всех?', async () => { await DM.del('/panel/chats/' + c.id); DM.route(); }) }, 'Удалить'))));
  };

  /* ---- App settings ---- */
  VIEWS.settings = async (b) => {
    const s = (await DM.get('/panel/settings')).settings;
    const reg = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(s.registration_open === '1'), 'aria-label': 'Регистрация открыта' });
    reg.addEventListener('click', () => reg.setAttribute('aria-checked', String(reg.getAttribute('aria-checked') !== 'true')));
    const ann = h('input', { type: 'text', value: s.announcement || '', maxlength: 300, placeholder: 'Объявление для всех пользователей', 'aria-label': 'Объявление' });
    const minv = h('input', { type: 'text', value: s.min_version || '', placeholder: '0.1.0', 'aria-label': 'Минимальная версия' });
    const mb = h('input', { type: 'text', inputmode: 'numeric', value: s.max_file_mb || '25', 'aria-label': 'Лимит файла, МБ' });
    b.appendChild(h('div', { class: 'group' }, h('div', { class: 'set' }, h('span', null, 'Регистрация открыта', h('small', null, 'Закрой после набора тестеров')), reg),
      h('div', { class: 'stack', style: 'padding:12px 0' }, h('label', null, 'Объявление', ann), h('label', null, 'Минимальная версия клиента', minv), h('label', null, 'Лимит файла, МБ (1–30)', mb),
        h('button', { class: 'btn solid block', type: 'button', onclick: async () => { try { await DM.put('/panel/settings', { registration_open: reg.getAttribute('aria-checked') === 'true', announcement: ann.value, min_version: minv.value, max_file_mb: Number(mb.value) }); DM.toast('Настройки сохранены'); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Сохранить'))));
  };

  /* ---- Updates ---- */
  VIEWS.gifts = (b) => DM.renderGiftAdmin(b);
  VIEWS.updates = async (b) => {
    const r = await DM.get('/panel/updates');
    const v = h('input', { type: 'text', placeholder: 'Версия, например 0.2.0', 'aria-label': 'Версия' }), n = h('input', { type: 'text', placeholder: 'Что нового', maxlength: 1000, 'aria-label': 'Что нового' });
    b.appendChild(h('div', { class: 'group' }, h('div', { class: 'stack', style: 'padding:12px 0' }, v, n, h('button', { class: 'btn solid block', type: 'button', onclick: async () => { try { await DM.post('/panel/updates', { version: v.value, notes: n.value }); DM.toast('Обновление опубликовано, клиенты увидят баннер'); DM.route(); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Опубликовать обновление'))));
    r.updates.forEach((u) => b.appendChild(h('div', { class: 'logline' }, h('em', null, u.version), ' ' + ago(u.created_at) + ' — ' + u.notes)));
  };

  /* ---- Logs ---- */
  VIEWS.logs = async (b) => {
    const f = h('input', { type: 'search', placeholder: 'Фильтр по действию, например support', 'aria-label': 'Фильтр журнала' }), list = h('div');
    b.appendChild(f); b.appendChild(list);
    const load = async () => {
      const r = await DM.get('/panel/logs' + (f.value.trim() ? '?action=' + encodeURIComponent(f.value.trim()) : '')); DM.clear(list);
      r.logs.forEach((l) => list.appendChild(h('div', { class: 'logline' }, h('em', null, l.action), ' ' + (l.actor || '—') + (l.target_user ? ' → @' + l.target_user : '') + (l.target ? ' [' + l.target + ']' : '') + (l.details ? ' ' + l.details : ''), h('br'), ago(l.created_at) + (l.ip ? ' · ' + l.ip : ''))));
      if (!r.logs.length) list.appendChild(h('p', { class: 'note' }, 'Записей нет.'));
    };
    let t; f.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); }); await load();
  };
})();
