'use strict';
// App shell, auth screens, chat list, contacts, profile and settings.
(function () {
  const DM = window.DM, h = DM.h;
  const root = () => document.getElementById('root');

  DM.onUnauthorized = () => { if (DM.me) { DM.me = null; DM.closeWs(); DM.toast('Сессия завершена. Войди снова.'); DM.showAuth(); } };

  /* ======================= AUTH ======================= */
  DM.showAuth = function (mode) {
    DM.hideChat && DM.hideChat();
    DM.closeWs();
    const needsOwner = DM.config.needs_owner;
    mode = mode || (needsOwner ? 'owner' : 'login');
    const err = h('div', { class: 'err', role: 'alert' });
    const f = {
      user: h('input', { type: 'text', id: 'f-user', placeholder: 'Логин (латиница, цифры, _)', autocomplete: 'username', autocapitalize: 'none', 'aria-label': 'Логин' }),
      pass: h('input', { type: 'password', id: 'f-pass', placeholder: 'Пароль (минимум 8 символов)', autocomplete: mode === 'login' ? 'current-password' : 'new-password', 'aria-label': 'Пароль' }),
      name: h('input', { type: 'text', id: 'f-name', placeholder: 'Имя', autocomplete: 'name', 'aria-label': 'Имя' }),
      code: h('input', { type: 'text', id: 'f-code', placeholder: mode === 'owner' ? 'Код настройки из консоли сервера' : 'Код восстановления', autocapitalize: 'characters', 'aria-label': 'Код' })
    };
    const tabs = h('div', { class: 'tabs2', role: 'tablist' },
      needsOwner ? h('button', { type: 'button', 'aria-pressed': mode === 'owner', onclick: () => DM.showAuth('owner') }, 'Создать Owner') : null,
      h('button', { type: 'button', 'aria-pressed': mode === 'login', onclick: () => DM.showAuth('login') }, 'Вход'),
      DM.config.registration_open ? h('button', { type: 'button', 'aria-pressed': mode === 'register', onclick: () => DM.showAuth('register') }, 'Регистрация') : null,
      h('button', { type: 'button', 'aria-pressed': mode === 'recover', onclick: () => DM.showAuth('recover') }, 'Забыл пароль'));
    const fields = { owner: [f.code, f.user, f.name, f.pass], login: [f.user, f.pass], register: [f.user, f.name, f.pass], recover: [f.user, f.code, f.pass] }[mode];
    if (mode === 'recover') f.pass.placeholder = 'Новый пароль';
    const label = { owner: 'Создать Owner', login: 'Войти', register: 'Создать аккаунт', recover: 'Сменить пароль' }[mode];
    const btn = h('button', { class: 'btn solid block', type: 'submit' }, label);
    const form = h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true;
      const device = (navigator.userAgent.match(/\(([^)]+)\)/) || [, 'web'])[1].slice(0, 60);
      try {
        let r;
        if (mode === 'login') r = await DM.post('/auth/login', { username: f.user.value, password: f.pass.value, device });
        else if (mode === 'register') r = await DM.post('/auth/register', { username: f.user.value, password: f.pass.value, display_name: f.name.value, device });
        else if (mode === 'owner') r = await DM.post('/setup/owner', { code: f.code.value.trim(), username: f.user.value, password: f.pass.value, display_name: f.name.value, device });
        else {
          r = await DM.post('/auth/recover', { username: f.user.value, recovery_code: f.code.value, new_password: f.pass.value });
          return showRecovery(r.recovery_code, 'Пароль изменён. Старые устройства отключены. Вот твой НОВЫЙ код восстановления:', () => DM.showAuth('login'));
        }
        DM.config.needs_owner = false;
        if (r.recovery_code) return showRecovery(r.recovery_code, 'Аккаунт создан. Сохрани код восстановления. Это единственный способ вернуть доступ, если забудешь пароль. Мы покажем его только один раз.', () => DM.start());
        DM.start();
      } catch (e2) { err.textContent = DM.errText(e2); btn.disabled = false; }
    } }, fields, err, btn);
    DM.clear(root()).appendChild(h('div', { class: 'app' },
      DM.config.announcement ? h('div', { class: 'banner warn' }, DM.config.announcement) : null,
      h('div', { class: 'auth gut' },
        h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), h('h1', null, 'DARK MESSENGER'), h('p', null, needsOwner ? 'Первый запуск: создай главный аккаунт Owner' : 'Чёрный. Зелёный. Свой.')),
        tabs, form, srvLine())));
  };

  function showRecovery(code, text, next) {
    const ok = h('button', { class: 'btn solid block', type: 'button', disabled: true, onclick: next }, 'Я сохранил код, продолжить');
    const chk = h('input', { type: 'checkbox', id: 'saved', onchange: () => { ok.disabled = !chk.checked; } });
    DM.clear(root()).appendChild(h('div', { class: 'app' }, h('div', { class: 'auth gut' },
      h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), h('h1', null, 'КОД ВОССТАНОВЛЕНИЯ')),
      h('p', { class: 'note' }, text), h('div', { class: 'codebox' }, code),
      h('button', { class: 'btn block', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(code); DM.toast('Скопировано'); } catch (e) { DM.toast('Выдели код и скопируй вручную'); } } }, 'Скопировать'),
      h('label', { style: 'display:flex;gap:10px;align-items:center' }, chk, 'Я записал код в надёжное место'), ok)));
  }

  /* ======================= SHELL ======================= */
  const TABS = [
    { id: 'chats', label: 'Чаты', icon: 'chat' },
    { id: 'contacts', label: 'Контакты', icon: 'users' },
    { id: 'gifts', label: 'Подарки', icon: 'gift' },
    { id: 'panel', label: 'Панель', icon: 'shield', show: () => DM.has('panel.view') && !DM.me.support },
    { id: 'profile', label: 'Профиль', icon: 'user' }
  ];
  let ui = {};

  // Server address (app only): the user can point the app at their own server.
  DM.serverSheet = function (onDone) {
    const inp = h('input', { type: 'url', value: DM.base, placeholder: 'https://dark-messenger.onrender.com', autocapitalize: 'none', autocomplete: 'off', 'aria-label': 'Адрес сервера' });
    const err = h('div', { class: 'err' });
    const m = DM.sheet('Адрес сервера', h('div', { class: 'stack' },
      h('p', { class: 'note' }, 'Адрес должен начинаться с https://. Смена адреса выходит из аккаунта на этом устройстве.'), inp, err,
      h('button', { class: 'btn solid block', type: 'button', onclick: async (e) => {
        const url = DM.normServer(inp.value);
        if (!url) { err.textContent = 'Нужен адрес вида https://имя.onrender.com'; return; }
        e.target.disabled = true; err.textContent = 'Проверяю соединение…';
        const old = DM.base; DM.base = url;
        if (!(await DM.ping(20000))) { DM.base = old; err.textContent = 'Сервер по этому адресу не отвечает как DARK MESSENGER'; e.target.disabled = false; return; }
        await DM.setServer(url); DM.me = null; DM.closeWs(); m.close(); (onDone || DM.start)();
      } }, 'Проверить и сохранить')));
    setTimeout(() => inp.focus(), 50);
  };
  const srvLine = () => DM.native ? h('div', { class: 'srvline' }, 'Сервер: ' + (DM.base ? DM.base.replace(/^https?:\/\//, '') : 'не задан'), h('button', { type: 'button', onclick: () => DM.serverSheet() }, 'изменить')) : null;

  // Shown while the server answers slowly (a free host needs up to a minute to wake up) or not at all.
  function showWake(text, failed) {
    DM.clear(root()).appendChild(h('div', { class: 'app' }, h('div', { class: 'wake' },
      h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), h('h1', null, 'DARK MESSENGER')),
      failed ? null : h('div', { class: 'pulse', 'aria-hidden': 'true' }),
      h('p', { role: 'status' }, text),
      failed ? h('button', { class: 'btn solid', type: 'button', onclick: () => DM.start() }, 'Повторить') : null,
      srvLine())));
  }
  async function waitServer() {
    if (DM.native && !DM.base) { DM.serverSheet(); showWake('Укажи адрес сервера, чтобы начать.', true); return false; }
    if (await DM.ping(8000)) return true;
    const t0 = Date.now();
    showWake(navigator.onLine === false ? 'Нет интернета. Проверь соединение.' : 'Просыпаю сервер… Бесплатный хостинг засыпает без активности, это занимает до минуты.');
    while (Date.now() - t0 < 100000) {
      if (await DM.ping(10000)) return true;
      await new Promise((ok) => setTimeout(ok, 2500));
    }
    showWake('Сервер не отвечает. Проверь интернет и адрес сервера.', true);
    return false;
  }

  DM.start = async function () {
    if (!(await waitServer())) return;
    try {
      DM.config = await DM.get('/config');
    } catch (e) { return showWake('Не удалось связаться с сервером: ' + DM.errText(e), true); }
    try {
      const r = await DM.get('/me');
      DM.me = r.user; DM.me.support = r.support;
    } catch (e) {
      if (e.code === 'offline') return showWake('Нет связи с сервером. Проверь интернет.', true);
      DM.me = null; return DM.showAuth();
    }
    document.documentElement.dataset.accent = DM.me.accent || 'green';
    if (DM.me.support) DM.tab = 'profile'; else DM.chats = [];
    DM.renderShell();
    if (!DM.me.support) { DM.connectWs(); DM.refreshChats(); DM.loadWallet(true); }
    DM.route();
    if (DM.native && DM.me.notif_enabled) DM.notifyPermission().then(() => DM.registerPush());
  };

  DM.renderShell = function () {
    const tabs = TABS.filter((t) => !t.show || t.show()).filter((t) => !DM.me.support || t.id === 'profile');
    ui = { title: h('h1'), actions: h('div', { style: 'display:flex;gap:2px' }), main: h('main', { class: 'gut' }), badges: {} };
    const banners = h('div');
    if (DM.me.support) banners.appendChild(h('div', { class: 'banner bad' }, 'Режим поддержки: ты вошёл как @' + DM.me.username + '. Сообщения скрыты. Все действия записываются.',
      h('button', { class: 'btn small', type: 'button', onclick: async () => { await DM.post('/support/exit').catch(() => {}); DM.start(); } }, 'Выйти')));
    else if (DM.config.announcement) banners.appendChild(h('div', { class: 'banner warn' }, DM.config.announcement));
    if (DM.config.latest_update && cmpVer(DM.config.latest_update.version, DM.config.app_version) > 0 && !DM.me.support)
      banners.appendChild(h('div', { class: 'banner' }, 'Доступно обновление ' + DM.config.latest_update.version + ': ' + DM.config.latest_update.notes));
    const nav = h('nav', { class: 'tabs', 'aria-label': 'Разделы' }, tabs.map((t) => {
      const b = h('button', { type: 'button', 'data-tab': t.id, onclick: () => { location.hash = '#/' + t.id; } }, DM.icon(t.icon), t.label);
      ui.badges[t.id] = b; return b;
    }));
    DM.clear(root()).appendChild(h('div', { class: 'app' }, banners, h('header', { class: 'top gut' }, ui.title, ui.actions), ui.main, nav));
  };
  function cmpVer(a, b) { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; }

  DM.updateBadge = function () {
    const n = DM.chats.reduce((s, c) => s + (c.unread || 0), 0);
    const b = ui.badges && ui.badges.chats; if (!b) return;
    const old = b.querySelector('.dot'); if (old) old.remove();
    if (n) b.appendChild(h('span', { class: 'dot' }, n > 99 ? '99+' : n));
    DM.updateWalletDot && DM.updateWalletDot();
    document.title = (n ? '(' + n + ') ' : '') + 'DARK MESSENGER';
  };

  DM.route = function () {
    if (!DM.me) return;
    const hash = location.hash.replace(/^#\/?/, '');
    const m = hash.match(/^chat\/(\d+)/);
    if (m && !DM.me.support) { DM.showChat(+m[1]); return; }
    DM.hideChat && DM.hideChat();
    let tab = hash.split('/')[0] || DM.tab;
    const allowed = TABS.filter((t) => (!t.show || t.show()) && (!DM.me.support || t.id === 'profile')).map((t) => t.id);
    if (!allowed.includes(tab)) tab = allowed[0];
    DM.tab = tab;
    for (const k of Object.keys(ui.badges)) { if (k === tab) ui.badges[k].setAttribute('aria-current', 'page'); else ui.badges[k].removeAttribute('aria-current'); }
    DM.clear(ui.actions); DM.clear(ui.main);
    ({ chats: renderChats, contacts: renderContacts, gifts: () => DM.renderGifts(ui.main, ui.title, ui.actions), panel: () => DM.renderPanel(ui.main, ui.title, hash), profile: renderProfile }[tab])();
    DM.updateBadge();
  };
  window.addEventListener('hashchange', () => DM.route());

  /* ======================= CHATS TAB ======================= */
  let searchBox, listBox, searchSeq = 0;
  function renderChats() {
    ui.title.textContent = 'Чаты';
    ui.actions.appendChild(h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Новый чат', onclick: newChatMenu }, DM.icon('plus')));
    searchBox = h('input', { type: 'search', placeholder: 'Поиск: чаты, люди, сообщения', 'aria-label': 'Поиск', style: 'margin-bottom:6px' });
    listBox = h('div');
    ui.main.appendChild(searchBox); if (DM.folderBar) ui.main.appendChild(DM.folderBar()); ui.main.appendChild(listBox);
    let t; searchBox.addEventListener('input', () => { clearTimeout(t); t = setTimeout(globalSearch, 250); });
    DM.renderChatList();
  }

  function chatRow(c) {
    const peer = c.peer;
    return h('button', { class: 'row', type: 'button', onclick: () => DM.openChat(c.id) },
      DM.avatar(c.type === 'dm' ? peer : { display_name: c.title }),
      h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, c.title), DM.chatMarks ? DM.chatMarks(c) : null, c.type === 'channel' ? h('span', { class: 'pill mute' }, 'канал') : null, peer ? DM.rankPill(peer) : null),
        h('small', null, (DM.typing[c.id] && Date.now() - DM.typing[c.id].t < 3500) ? 'печатает…' : (c.type !== 'dm' && c.last && c.last.sender.id !== DM.me.id ? c.last.sender.display_name + ': ' : '') + DM.preview(c.last))),
      h('div', { class: 'side' }, h('span', null, c.last ? DM.fmtListTime(c.last.created_at) : ''), c.unread ? h('span', { class: 'badge' }, c.unread) : null));
  }

  DM.renderChatList = function () {
    if (DM.tab !== 'chats' || !listBox || !listBox.isConnected || (searchBox && searchBox.value.trim().length >= 2)) return;
    DM.clear(listBox);
    if (!DM.chats.length) listBox.appendChild(h('div', { class: 'note', style: 'text-align:center;padding:40px 10px' }, 'Чатов пока нет. Нажми «+», найди человека по имени или @логину и напиши ему.'));
    (DM.visibleChats ? DM.visibleChats() : DM.chats).forEach((c) => listBox.appendChild(chatRow(c)));
    if (DM.chats.length && !listBox.firstChild) listBox.appendChild(h('div', { class: 'note', style: 'text-align:center;padding:30px 10px' }, 'В этой папке пока нет чатов.'));
  };

  async function globalSearch() {
    const v = searchBox.value.trim(), seq = ++searchSeq;
    if (v.replace(/^@/, '').length < 2) return DM.renderChatList();
    DM.clear(listBox);
    const own = DM.chats.filter((c) => c.title.toLowerCase().includes(v.toLowerCase().replace(/^@/, '')));
    if (own.length) { listBox.appendChild(h('div', { class: 'sec' }, 'Мои чаты')); own.forEach((c) => listBox.appendChild(chatRow(c))); }
    try {
      const [u, pc, ms] = await Promise.all([DM.get('/users/search?q=' + encodeURIComponent(v)), DM.get('/chats/public?q=' + encodeURIComponent(v)), DM.get('/search/messages?q=' + encodeURIComponent(v))]);
      if (seq !== searchSeq) return;
      const users = u.users.filter((x) => x.id !== DM.me.id);
      if (users.length) { listBox.appendChild(h('div', { class: 'sec' }, 'Люди')); users.forEach((x) => listBox.appendChild(h('button', { class: 'row', type: 'button', onclick: () => DM.userCard(x.id) }, DM.avatar(x), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, x.display_name), DM.rankPill(x)), h('small', null, '@' + x.username + ' · ' + DM.lastSeen(x)))))); }
      const pubs = pc.chats.filter((c) => !DM.chats.some((m) => m.id === c.id));
      if (pubs.length) { listBox.appendChild(h('div', { class: 'sec' }, 'Группы и каналы')); pubs.forEach((c) => listBox.appendChild(h('button', { class: 'row', type: 'button', onclick: () => DM.openChat(c.id) }, DM.avatar({ display_name: c.title }), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, c.title)), h('small', null, '@' + c.handle + ' · ' + c.members_count))))); }
      if (ms.results.length) { listBox.appendChild(h('div', { class: 'sec' }, 'Сообщения')); ms.results.forEach((r) => listBox.appendChild(h('button', { class: 'row', type: 'button', onclick: () => DM.openChat(r.chat.id) }, DM.avatar(r.chat.type === 'dm' ? r.chat.peer : { display_name: r.chat.title }, 'sm'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, r.chat.title)), h('small', null, DM.preview(r.message)))))); }
      if (!listBox.firstChild) listBox.appendChild(h('p', { class: 'note' }, 'Ничего не найдено.'));
    } catch (e) { listBox.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
  }

  function newChatMenu() {
    const sh = DM.sheet('Создать', h('div', null,
      DM.option('Написать человеку', () => { sh.close(); const s2 = DM.sheet('Кому написать?', DM.userPicker((u) => { s2.close(); DM.openUserChat(u.id); })); }),
      DM.option('Новая группа', () => { sh.close(); createGroup('group'); }),
      DM.option('Новый канал', () => { sh.close(); createGroup('channel'); })));
  }
  async function createGroup(type) {
    let contacts = []; try { contacts = (await DM.get('/contacts')).contacts; } catch (e) {}
    const title = h('input', { type: 'text', placeholder: type === 'group' ? 'Название группы' : 'Название канала', maxlength: 60, 'aria-label': 'Название' });
    const handle = h('input', { type: 'text', placeholder: 'Публичный адрес (необязательно)', maxlength: 32, 'aria-label': 'Адрес' });
    const err = h('div', { class: 'err' }), chosen = new Set();
    const chips = h('div', { class: 'chips' }, contacts.map((u) => h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', onclick: (e) => { const b = e.currentTarget; if (chosen.has(u.id)) { chosen.delete(u.id); b.setAttribute('aria-pressed', 'false'); } else { chosen.add(u.id); b.setAttribute('aria-pressed', 'true'); } } }, u.display_name)));
    const sh = DM.sheet(type === 'group' ? 'Новая группа' : 'Новый канал', h('div', { class: 'stack' }, title, handle,
      contacts.length ? h('div', null, h('div', { class: 'sec' }, 'Добавить из контактов'), chips) : h('p', { class: 'note' }, 'Участников можно добавить позже.'), err,
      h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
        try { const r = await DM.post('/chats', { type, title: title.value, handle: handle.value || undefined, members: [...chosen] }); sh.close(); await DM.refreshChats(); DM.openChat(r.chat.id); }
        catch (e) { err.textContent = DM.errText(e); }
      } }, 'Создать')));
  }

  /* ======================= CONTACTS TAB ======================= */
  DM.onPresence = () => { if (DM.tab === 'contacts' && ui.refreshContacts) ui.refreshContacts(); };
  async function renderContacts() {
    ui.title.textContent = 'Контакты';
    const find = h('input', { type: 'search', placeholder: 'Найти человека по имени или @логину', 'aria-label': 'Поиск людей' });
    const found = h('div'), lists = h('div');
    ui.main.appendChild(find); ui.main.appendChild(found); ui.main.appendChild(lists);
    let t; find.addEventListener('input', () => {
      clearTimeout(t); t = setTimeout(async () => {
        DM.clear(found); const v = find.value.trim(); if (v.replace(/^@/, '').length < 2) return;
        try {
          const r = await DM.get('/users/search?q=' + encodeURIComponent(v));
          const us = r.users.filter((u) => u.id !== DM.me.id);
          found.appendChild(h('div', { class: 'sec' }, 'Найдено'));
          us.forEach((u) => found.appendChild(userRow(u)));
          if (!us.length) found.appendChild(h('p', { class: 'note' }, 'Никого не найдено.'));
        } catch (e) { found.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
      }, 250);
    });
    const userRow = (u, extra) => h('button', { class: 'row', type: 'button', onclick: () => DM.userCard(u.id) }, DM.avatar(u), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, u.display_name), DM.rankPill(u)), h('small', null, '@' + u.username + ' · ' + DM.lastSeen(u))), extra || null);
    const load = async () => {
      if (DM.tab !== 'contacts') return;
      let r; try { r = await DM.get('/contacts'); } catch (e) { return; }
      DM.clear(lists);
      if (r.incoming.length) { lists.appendChild(h('div', { class: 'sec' }, 'Заявки в друзья')); r.incoming.forEach((u) => lists.appendChild(userRow(u, h('span', { class: 'btn small', role: 'button', onclick: async (e) => { e.stopPropagation(); try { await DM.post('/contacts/' + u.id + '/accept'); load(); } catch (er) { DM.toast(DM.errText(er)); } } }, 'Принять')))); }
      lists.appendChild(h('div', { class: 'sec' }, 'Друзья · ' + r.contacts.length));
      if (!r.contacts.length) lists.appendChild(h('p', { class: 'note' }, 'Пока никого. Найди людей поиском выше.'));
      r.contacts.forEach((u) => lists.appendChild(userRow(u)));
      if (r.outgoing.length) { lists.appendChild(h('div', { class: 'sec' }, 'Отправленные заявки')); r.outgoing.forEach((u) => lists.appendChild(userRow(u))); }
    };
    ui.refreshContacts = load; DM.wsHandlers.contacts_update = load; await load();
  }

  /* ======================= PROFILE TAB ======================= */
  function renderProfile() {
    const me = DM.me, sup = !!me.support;
    ui.title.textContent = 'Профиль';
    const err = h('div', { class: 'err' });
    const name = h('input', { type: 'text', value: me.display_name, maxlength: 40, 'aria-label': 'Имя' });
    const uname = h('input', { type: 'text', value: me.username, maxlength: 24, autocapitalize: 'none', 'aria-label': 'Логин' });
    const bio = h('input', { type: 'text', value: me.bio, maxlength: 300, placeholder: 'О себе', 'aria-label': 'Описание' });
    const status = h('input', { type: 'text', value: me.status_text, maxlength: 60, placeholder: 'Статус, например «Кодю DARK CLIENT»', 'aria-label': 'Статус' });
    const avatarIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async () => {
      const f = avatarIn.files[0]; avatarIn.value = ''; if (!f) return;
      try { const r = await DM.api('POST', '/me/avatar', undefined, f); DM.me = Object.assign(r.user, { support: me.support }); DM.toast('Аватар обновлён'); DM.route(); } catch (e) { DM.toast(DM.errText(e)); }
    } });
    const ava = DM.avatar(me, 'big'); ava.style.cursor = 'pointer';
    if (!sup) ava.addEventListener('click', () => avatarIn.click());
    ui.main.appendChild(h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 0 14px;text-align:center' },
      ava, avatarIn, h('b', { style: 'font-size:21px' }, me.display_name, ' ', DM.rankPill(me)), h('small', { style: 'color:var(--muted)' }, '@' + me.username), !sup ? h('small', { style: 'color:var(--muted)' }, 'Нажми на аватар, чтобы сменить') : null));

    if (!sup) {
      ui.main.appendChild(h('div', { class: 'group' }, h('div', { class: 'stack', style: 'padding:12px 0' }, name, uname, status, bio, err,
        h('button', { class: 'btn block', type: 'button', onclick: async () => {
          const body = { display_name: name.value, username: uname.value, bio: bio.value, status_text: status.value };
          const save = async () => { const r = await DM.patch('/me', body); DM.me = Object.assign(r.user, { support: null }); err.textContent = ''; DM.toast('Сохранено'); DM.route(); };
          try { await save(); } catch (e) {
            if (e.code === 'price_required' && e.data && e.data.price) DM.confirmSheet('Короткий логин @' + uname.value + ' стоит ' + e.data.price + ' DARK монет. Купить?', async () => { body.confirm_price = e.data.price; await save(); });
            else err.textContent = DM.errText(e);
          }
        } }, 'Сохранить профиль'))));

      // appearance: light / dark, themes, level, missions, bots, QR
      ui.main.appendChild(h('div', { class: 'sec' }, 'Оформление'));
      ui.main.appendChild(h('div', { class: 'group', style: 'padding:12px 0' }, DM.modeSwitch(), h('button', { class: 'btn block', type: 'button', style: 'margin-top:8px', onclick: DM.themesSheet }, '🎨 Цветовые темы и магазин')));
      ui.main.appendChild(h('div', { class: 'sec' }, 'DARK'));
      DM.profileExtras(ui.main);

      // privacy
      const sw = (label, sub, on, fn) => { const b = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label }); b.addEventListener('click', async () => { const v = b.getAttribute('aria-checked') !== 'true'; try { await fn(v); b.setAttribute('aria-checked', String(v)); } catch (e) { DM.toast(DM.errText(e)); } }); return h('div', { class: 'set' }, h('span', null, label, sub ? h('small', null, sub) : null), b); };
      const savePriv = async (patch) => { const p = Object.assign({ last_seen: me.privacy.last_seen, who_can_message: me.privacy.who_can_message, read_receipts: me.privacy.read_receipts, notif_enabled: me.notif_enabled }, patch); const r = await DM.put('/me/privacy', p); DM.me = Object.assign(r.user, { support: null }); };
      const sel = (opts, cur, fn) => { const s = h('select', { 'aria-label': 'Выбор' }, opts.map(([v, l]) => h('option', { value: v, selected: v === cur }, l))); s.addEventListener('change', () => fn(s.value).catch((e) => DM.toast(DM.errText(e)))); return s; };
      ui.main.appendChild(h('div', { class: 'sec' }, 'Приватность и уведомления'));
      ui.main.appendChild(h('div', { class: 'group' },
        h('div', { class: 'set' }, h('span', null, 'Кто видит, когда я в сети'), sel([['all', 'Все'], ['contacts', 'Контакты'], ['nobody', 'Никто']], me.privacy.last_seen, (v) => savePriv({ last_seen: v }))),
        h('div', { class: 'set' }, h('span', null, 'Кто может писать мне'), sel([['all', 'Все'], ['contacts', 'Только контакты']], me.privacy.who_can_message, (v) => savePriv({ who_can_message: v }))),
        sw('Отметки о прочтении', 'Если выключить, ты тоже не видишь чужие', me.privacy.read_receipts, (v) => savePriv({ read_receipts: v })),
        sw('Уведомления', 'О новых сообщениях', me.notif_enabled, async (v) => {
          if (v && !(await DM.notifyPermission())) DM.toast(DM.native ? 'Разреши уведомления для DARK MESSENGER в настройках Android' : 'Разреши уведомления в настройках браузера');
          await savePriv({ notif_enabled: v });
        })));
      ui.main.appendChild(h('div', { class: 'group' }, h('div', { class: 'set' }, h('span', null, 'Заблокированные'), h('button', { class: 'btn small', type: 'button', onclick: blockedList }, 'Открыть'))));
    }

    // security
    ui.main.appendChild(h('div', { class: 'sec' }, 'Безопасность'));
    const sessBox = h('div');
    ui.main.appendChild(h('div', { class: 'group' },
      !sup ? h('div', { class: 'set' }, h('span', null, 'Сменить пароль'), h('button', { class: 'btn small', type: 'button', onclick: changePassword }, 'Изменить')) : null,
      !sup ? h('div', { class: 'set' }, h('span', null, 'Доступ для поддержки', h('small', null, 'Одноразовый код на 15 минут')), h('button', { class: 'btn small', type: 'button', onclick: supportGrant }, 'Код')) : null,
      h('div', { class: 'set' }, h('span', null, 'Журнал безопасности', h('small', null, 'Входы, смена паролей, доступ поддержки')), h('button', { class: 'btn small', type: 'button', onclick: securityLog }, 'Открыть'))));
    ui.main.appendChild(h('div', { class: 'sec' }, 'Мои устройства')); ui.main.appendChild(sessBox);
    const loadSess = async () => {
      try {
        const r = await DM.get('/me/sessions'); DM.clear(sessBox);
        sessBox.appendChild(h('div', { class: 'group' }, r.sessions.map((s) => h('div', { class: 'set' }, h('span', null, (s.device || 'Устройство') + (s.current ? ' · это устройство' : '') + (s.support ? ' · ПОДДЕРЖКА' : ''), h('small', null, 'активность ' + DM.fmtDate(s.last_used) + ' ' + DM.fmtTime(s.last_used))),
          !s.current ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => { try { await DM.del('/me/sessions/' + s.id); loadSess(); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Завершить') : null))));
      } catch (e) {}
    };
    loadSess();

    if (!sup) {
      ui.main.appendChild(h('div', { class: 'sec' }, 'О приложении'));
      ui.main.appendChild(h('div', { class: 'group' },
        h('div', { class: 'set' }, h('span', null, 'Версия'), h('span', { class: 'pill mute' }, DM.config.app_version)),
        DM.native ? h('div', { class: 'set' }, h('span', null, 'Сервер', h('small', null, DM.base.replace(/^https?:\/\//, ''))), h('button', { class: 'btn small', type: 'button', onclick: () => DM.serverSheet() }, 'Изменить')) : null,
        h('div', { class: 'set' }, h('span', null, 'Соединение'), h('button', { class: 'btn small', type: 'button', onclick: async (e) => { e.target.disabled = true; const ok = await DM.ping(10000); DM.toast(ok ? 'Сервер отвечает, база данных работает' : 'Сервер не отвечает'); e.target.disabled = false; } }, 'Проверить')),
        h('div', { class: 'set' }, h('span', null, 'Сообщить об ошибке'), h('button', { class: 'btn small', type: 'button', onclick: () => DM.askText('Что сломалось?', 'Опиши проблему', 'Отправить', async (t) => { if (t.length < 5) throw Object.assign(new Error('Опиши подробнее'), { code: 'x' }); await DM.post('/bugs', { text: t }); DM.toast('Спасибо, отчёт отправлен'); }) }, 'Написать'))));
      ui.main.appendChild(h('button', { class: 'btn danger block', type: 'button', style: 'margin-top:8px', onclick: async () => { await DM.post('/auth/logout').catch(() => {}); await DM.setTokens(null); DM.me = null; DM.closeWs(); DM.chats = []; DM.start(); } }, 'Выйти из аккаунта'));
    }
  }

  function changePassword() {
    const o = h('input', { type: 'password', placeholder: 'Текущий пароль', autocomplete: 'current-password', 'aria-label': 'Текущий пароль' });
    const n = h('input', { type: 'password', placeholder: 'Новый пароль (8+ символов)', autocomplete: 'new-password', 'aria-label': 'Новый пароль' });
    const err = h('div', { class: 'err' });
    const sh = DM.sheet('Смена пароля', h('div', { class: 'stack' }, o, n, err, h('p', { class: 'note' }, 'Другие устройства будут отключены.'), h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
      try { await DM.post('/me/password', { old_password: o.value, new_password: n.value }); sh.close(); DM.toast('Пароль изменён'); DM.route(); } catch (e) { err.textContent = DM.errText(e); }
    } }, 'Сменить')));
  }
  async function supportGrant() {
    try {
      const r = await DM.post('/me/support-grant');
      const sh = DM.sheet('Код для поддержки', h('div', { class: 'stack' }, h('p', { class: 'note' }, 'Назови этот код только сотруднику поддержки, которому доверяешь. Он действует 15 минут и срабатывает один раз. Сотрудник увидит только профиль и список устройств. Переписки, контакты и пароль ему недоступны. Каждый вход записывается в твой журнал безопасности.'),
        h('div', { class: 'codebox' }, r.code), h('button', { class: 'btn danger block', type: 'button', onclick: async () => { await DM.del('/me/support-grant').catch(() => {}); sh.close(); DM.toast('Код отозван'); } }, 'Отозвать код')));
    } catch (e) { DM.toast(DM.errText(e)); }
  }
  async function securityLog() {
    try {
      const r = await DM.get('/me/security-log');
      DM.sheet('Журнал безопасности', r.log.length ? h('div', null, r.log.map((l) => h('div', { class: 'logline' }, h('em', null, l.action), ' ' + (l.actor_name ? 'от ' + l.actor_name + ' ' : '') + (l.details || ''), h('br'), DM.fmtDate(l.created_at) + ' ' + DM.fmtTime(l.created_at)))) : h('p', { class: 'note' }, 'Записей пока нет.'));
    } catch (e) { DM.toast(DM.errText(e)); }
  }
  async function blockedList() {
    try {
      const r = await DM.get('/blocks');
      const sh = DM.sheet('Заблокированные', r.blocked.length ? h('div', null, r.blocked.map((u) => h('div', { class: 'row' }, DM.avatar(u, 'sm'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, u.display_name)), h('small', null, '@' + u.username)),
        h('button', { class: 'btn small', type: 'button', onclick: async () => { await DM.del('/blocks/' + u.id); sh.close(); blockedList(); } }, 'Разблокировать')))) : h('p', { class: 'note' }, 'Никого нет в списке.'));
    } catch (e) { DM.toast(DM.errText(e)); }
  }

  /* ======================= realtime extras ======================= */
  DM.wsHandlers.me_update = async () => { try { const r = await DM.get('/me'); DM.me = Object.assign(r.user, { support: r.support }); DM.renderShell(); DM.route(); } catch (e) {} };
  DM.wsHandlers.config_update = async () => { try { DM.config = await DM.get('/config'); } catch (e) {} };
  DM.wsHandlers.support_started = (d) => DM.toast('Сотрудник поддержки ' + d.by + ' открыл сессию с твоего разрешения.');
})();
