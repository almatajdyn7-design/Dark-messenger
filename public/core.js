'use strict';
// Core helpers: DOM builder, API client, icons, formatting, websocket.
window.DM = { me: null, config: {}, chats: [], tab: 'chats', typing: {}, unreadTotal: 0 };
(function () {
  const DM = window.DM;

  /* ---------- DOM builder: all user text goes through text nodes, never innerHTML ---------- */
  DM.h = function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'style') e.style.cssText = v;
      else if (k === 'value') e.value = v;
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
    const add = (c) => {
      if (c == null || c === false) return;
      if (Array.isArray(c)) return c.forEach(add);
      e.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    kids.forEach(add);
    return e;
  };
  const h = DM.h;
  DM.$ = (s, r) => (r || document).querySelector(s);
  DM.clear = (e) => { while (e.firstChild) e.removeChild(e.firstChild); return e; };

  const ICONS = {
    chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    clip: '<path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3L14 7.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    file: '<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/>',
    pin: '<path d="M9 3h6l-1 6 3 3v2H7v-2l3-3zM12 14v7"/>',
    more: '<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>'
  };
  DM.addIcons = (o) => Object.assign(ICONS, o);
  DM.icon = function (name) {
    const span = document.createElement('span');
    span.style.display = 'contents';
    span.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
    return span.firstChild;
  };

  /* ---------- text ---------- */
  const ERR = {
    bad_credentials: 'Неверный логин или пароль', too_many_attempts: 'Слишком много попыток. Подожди несколько минут.', rate_limited: 'Слишком часто. Подожди немного.',
    banned: 'Аккаунт заблокирован', bad_username: 'Логин: 3–24 символа, латиница, цифры и _', weak_password: 'Пароль: минимум 8 символов', username_taken: 'Этот логин занят',
    reserved_username: 'Этот логин зарезервирован', registration_closed: 'Регистрация закрыта', bad_recovery: 'Неверный логин или код восстановления',
    bad_setup_code: 'Неверный код настройки', owner_exists: 'Owner уже создан', forbidden: 'Нет прав на это действие', unauthorized: 'Нужно войти',
    not_member: 'Ты не участник этого чата', channel_readonly: 'В канале пишут только администраторы', blocked: 'Пользователь заблокирован', contacts_only: 'Этот человек принимает сообщения только от контактов',
    file_too_large: 'Файл слишком большой', too_large: 'Слишком большой запрос', empty: 'Пустое сообщение', ai_not_configured: 'ИИ не подключён: на сервере нет ключа ANTHROPIC_API_KEY',
    ai_error: 'ИИ вернул ошибку', ai_unreachable: 'Не удалось связаться с ИИ', handle_taken: 'Этот адрес занят', bad_handle: 'Адрес: 4–32 символа, латиница, цифры и _',
    bad_support_code: 'Неверный код, либо пользователь не разрешил доступ', support_mode_restricted: 'В режиме поддержки это недоступно', vip_only: 'Эта тема доступна для VIP',
    owner_cannot_leave: 'Владелец не может выйти из чата', chat_admin_only: 'Только для администраторов чата', chat_owner_only: 'Только для владельца чата', not_found: 'Не найдено',
    not_enough_coins: 'Не хватает DARK монет', already_claimed: 'Бонус за сегодня уже получен', sold_out: 'Тираж закончился', already_upgraded: 'Уже улучшен', listed: 'Предмет выставлен на рынок: сними его с продажи', upgrade_first: 'Сначала улучши подарок: на рынке продаются только уникальные', price_changed: 'Цена изменилась, обнови список', not_for_sale: 'Уже не продаётся', own_item: 'Это твой предмет', bad_price: 'Цена: целое число от 1 до 100000', not_editable: 'Это сообщение нельзя изменить', not_forwardable: 'Это сообщение нельзя переслать', slug_taken: 'Такой код уже есть', no_such_call: 'Звонок уже завершён', already_in_call: 'Ты уже в звонке', csrf: 'Запрос отклонён', server_error: 'Ошибка сервера', bad_image: 'Нужна картинка PNG, JPEG или WebP'
  };
  DM.errText = (e) => (e && (ERR[e.code] || e.message)) || 'Что-то пошло не так';

  const p2 = (n) => ('0' + n).slice(-2);
  DM.fmtTime = (ms) => { const d = new Date(ms); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
  DM.fmtDate = (ms) => { const d = new Date(ms); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' + d.getFullYear(); };
  DM.fmtDay = (ms) => {
    const d = new Date(ms), t = new Date(); const sod = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((sod(t) - sod(d)) / 86400000);
    if (diff === 0) return 'Сегодня'; if (diff === 1) return 'Вчера'; return DM.fmtDate(ms);
  };
  DM.fmtListTime = (ms) => {
    const d = new Date(ms), t = new Date();
    if (d.toDateString() === t.toDateString()) return DM.fmtTime(ms);
    if (t - d < 6 * 86400000) return ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][d.getDay()];
    return p2(d.getDate()) + '.' + p2(d.getMonth() + 1);
  };
  DM.lastSeen = (u) => {
    if (!u) return '';
    if (u.online) return 'в сети';
    if (u.last_seen_hidden || !u.last_seen) return 'был(а) недавно';
    const d = new Date(u.last_seen), t = new Date();
    return d.toDateString() === t.toDateString() ? 'был(а) в ' + DM.fmtTime(u.last_seen) : 'был(а) ' + DM.fmtDate(u.last_seen);
  };
  DM.size = (b) => b < 1024 ? b + ' Б' : b < 1048576 ? (b / 1024).toFixed(1) + ' КБ' : (b / 1048576).toFixed(1) + ' МБ';
  DM.rankPill = (u) => (u && u.rank && u.rank !== 'USER') ? h('span', { class: 'rank ' + u.rank }, u.rank_label || u.rank) : null;
  DM.has = (perm) => !!DM.me && (DM.me.perms.includes('*') || DM.me.perms.includes(perm));
  DM.preview = (m) => {
    if (!m) return 'Нет сообщений';
    const who = m.sender && DM.me && m.sender.id === DM.me.id ? 'Вы: ' : '';
    if (m.kind === 'gift') return who + '🎁 Подарок' + (m.gift ? ' «' + m.gift.type.name + '»' : '');
    if (m.kind === 'poll') return who + '📊 ' + (m.text || 'Опрос');
    if (m.kind === 'call') return '📞 ' + (DM.callLabel ? DM.callLabel(m).text : 'Звонок');
    const k = { image: '🖼 Фото', video: '🎞 Видео', voice: '🎤 Голосовое', audio: '🎵 Аудио', file: '📎 ' + (m.file ? m.file.name : 'Файл') }[m.kind];
    return who + (k ? (m.text ? k + ' ' + m.text : k) : m.text);
  };

  DM.avatar = function (u, cls) {
    const name = (u && (u.display_name || u.title)) || '?';
    const a = h('div', { class: 'ava ' + (cls || '') }, u && u.has_avatar && u.username ? null : name.trim().charAt(0).toUpperCase());
    if (u && u.has_avatar && u.id && u.username) DM.setBg(a, '/api/users/' + u.id + '/avatar');
    if (u && u.online && !cls) a.appendChild(h('span', { class: 'on' }));
    return a;
  };

  let toastT;
  DM.toast = (t) => { const n = document.getElementById('toast'); n.textContent = t; n.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { n.hidden = true; }, 2600); };

  /* ---------- platform, storage, server address ---------- */
  // Inside the Android app (Capacitor) the page is bundled and the API lives on a remote HTTPS server.
  // In a browser the page and the API share one origin and the session is an HttpOnly cookie.
  DM.native = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
  DM.plugin = (name) => { try { return DM.native ? window.Capacitor.registerPlugin(name) : null; } catch (e) { return null; } };
  const Pref = DM.plugin('Preferences');
  DM.store = {
    async get(k) { try { return Pref ? (await Pref.get({ key: k })).value : window.localStorage.getItem('dm_' + k); } catch (e) { return null; } },
    async set(k, v) { try { if (Pref) await Pref.set({ key: k, value: String(v) }); else window.localStorage.setItem('dm_' + k, String(v)); } catch (e) {} },
    async del(k) { try { if (Pref) await Pref.remove({ key: k }); else window.localStorage.removeItem('dm_' + k); } catch (e) {} }
  };
  DM.base = '';          // '' in the browser, 'https://host' in the app
  DM.tokens = null;      // app only: { access_token, refresh_token, access_expires_at }

  // Accepts only https:// addresses (plain http only for a local test server).
  DM.normServer = (v) => {
    v = String(v || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
    let u; try { u = new URL(v); } catch (e) { return null; }
    const local = /^(localhost|127\.0\.0\.1|10\.0\.2\.2)$/.test(u.hostname);
    if (u.protocol !== 'https:' && !local) return null;
    if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '')) return null;
    return u.origin;
  };
  DM.init = async function () {
    if (!DM.native) return;
    DM.base = (await DM.store.get('server_url')) || DM.normServer(window.DM_DEFAULT_SERVER || '') || '';
    try { DM.tokens = JSON.parse((await DM.store.get('tokens')) || 'null'); } catch (e) { DM.tokens = null; }
  };
  DM.setServer = async (url) => { DM.base = url; await DM.store.set('server_url', url); await DM.setTokens(null); };
  // access_expires_in (a duration) is used instead of the server's clock, so a wrong clock on the phone does not matter
  DM.setTokens = async (t) => { if (t && t.access_expires_in != null) t.exp = Date.now() + t.access_expires_in; DM.tokens = t; if (t) await DM.store.set('tokens', JSON.stringify(t)); else await DM.store.del('tokens'); };

  /* ---------- network state ---------- */
  DM.net = true;
  DM.setNet = (ok) => {
    if (DM.net === ok) return; DM.net = ok;
    const bar = document.getElementById('netbar'); if (bar) bar.hidden = ok;
    if (ok && DM.onBackOnline) DM.onBackOnline();
  };
  window.addEventListener('offline', () => DM.setNet(false));
  window.addEventListener('online', () => { DM.setNet(true); });

  /* ---------- API ---------- */
  const TIMEOUT = 25000;
  async function send(method, url, body, rawBody, auth) {
    const headers = { 'x-dm': '1' };
    if (DM.native) { headers['x-dm-client'] = 'native'; if (auth !== false && DM.tokens) headers.authorization = 'Bearer ' + DM.tokens.access_token; }
    let payload;
    if (rawBody) { headers['content-type'] = rawBody.type || 'application/octet-stream'; payload = rawBody; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), rawBody ? 120000 : TIMEOUT);
    let r;
    try { r = await fetch(DM.base + '/api' + url, { method, headers, body: payload, credentials: DM.native ? 'omit' : 'same-origin', signal: ctl.signal }); }
    catch (e) { DM.setNet(false); throw Object.assign(new Error(e && e.name === 'AbortError' ? 'Сервер не отвечает' : 'Нет связи с сервером'), { code: 'offline' }); }
    finally { clearTimeout(timer); }
    DM.setNet(true);
    let j = null; try { j = await r.json(); } catch (e) {}
    return { ok: r.ok, status: r.status, json: j };
  }

  // One refresh at a time: parallel 401s wait for the same request instead of burning the single-use refresh token.
  let refreshing = null;
  DM.refreshSession = () => refreshing || (refreshing = (async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (DM.native && !(DM.tokens && DM.tokens.refresh_token)) return false;
        const r = await send('POST', '/auth/refresh', DM.native ? { refresh_token: DM.tokens.refresh_token } : {}, undefined, false);
        if (r.ok) { if (DM.native) await DM.setTokens(r.json.tokens); return true; }
        if (r.status === 409) { await new Promise((ok) => setTimeout(ok, 500)); continue; }   // somebody else rotated it a moment ago
        if (r.status === 401) { if (DM.native) await DM.setTokens(null); return false; }   // the session is really over
        throw Object.assign(new Error('Сервер временно недоступен'), { code: 'offline', status: r.status });    // 429/5xx: try again later, do not sign out
      }
      return false;
    } catch (e) { if (e.code === 'offline') throw e; return false; }
    finally { setTimeout(() => { refreshing = null; }, 0); }
  })());

  DM.api = async function (method, url, body, rawBody) {
    // renew a token that is about to expire before it causes a 401
    if (DM.native && DM.tokens && !/^\/(auth|setup)\//.test(url) && DM.tokens.exp - Date.now() < Math.min(60000, DM.tokens.access_expires_in / 4)) { try { await DM.refreshSession(); } catch (e) {} }
    let r = await send(method, url, body, rawBody);
    if (r.status === 401 && !/^\/(auth\/(login|register|refresh|recover)|setup)/.test(url)) {
      if (await DM.refreshSession()) r = await send(method, url, body, rawBody);
    }
    if (!r.ok) {
      const j = r.json;
      const err = Object.assign(new Error((j && j.error) || 'error'), { status: r.status, code: j && j.error, data: j });
      if (r.status === 401 && DM.onUnauthorized && !/^\/(auth|setup)\//.test(url)) DM.onUnauthorized();
      throw err;
    }
    if (DM.native && r.json && r.json.tokens && /^\/(auth\/(login|register)|setup\/owner)/.test(url)) await DM.setTokens(r.json.tokens);
    return r.json;
  };
  DM.get = (u) => DM.api('GET', u);
  DM.post = (u, b) => DM.api('POST', u, b || {});
  DM.patch = (u, b) => DM.api('PATCH', u, b || {});
  DM.put = (u, b) => DM.api('PUT', u, b || {});
  DM.del = (u) => DM.api('DELETE', u);

  // Server connection check. A free host sleeps and needs up to a minute to wake up.
  DM.ping = async (ms) => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 8000);
    try { const r = await fetch(DM.base + '/api/health', { cache: 'no-store', signal: ctl.signal }); const j = await r.json(); return !!(j && j.ok); }
    catch (e) { return false; } finally { clearTimeout(t); }
  };

  /* ---------- media (avatars, files) ---------- */
  // Browser: the cookie authorises plain URLs. App: the request needs the Bearer header, so the file is fetched and shown as a blob.
  const blobs = new Map();
  DM.mediaBlob = async (path) => {
    if (blobs.has(path)) return blobs.get(path);
    const p = (async () => {
      const go = () => fetch(DM.base + path, { headers: { authorization: 'Bearer ' + (DM.tokens ? DM.tokens.access_token : ''), 'x-dm-client': 'native' }, credentials: 'omit' });
      let r = await go();
      if (r.status === 401 && await DM.refreshSession()) r = await go();
      if (!r.ok) throw new Error('media ' + r.status);
      return URL.createObjectURL(await r.blob());
    })();
    blobs.set(path, p); if (blobs.size > 150) blobs.delete(blobs.keys().next().value);
    p.catch(() => blobs.delete(path));
    return p;
  };
  DM.setSrc = (el, path) => { if (!DM.native) { el.src = path; return el; } DM.mediaBlob(path).then((u) => { el.src = u; }).catch(() => {}); return el; };
  DM.setBg = (el, path) => { if (!DM.native) { el.style.backgroundImage = 'url(' + path + ')'; return; } DM.mediaBlob(path).then((u) => { el.style.backgroundImage = 'url(' + u + ')'; }).catch(() => {}); };
  DM.downloadFile = async (f) => {
    try {
      const u = DM.native ? await DM.mediaBlob('/api/files/' + f.id) : '/api/files/' + f.id;
      const a = document.createElement('a'); a.href = u; a.download = f.name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { DM.toast('Не удалось скачать файл'); }
  };

  /* ---------- modal sheet ---------- */
  DM.sheet = function (title, content, opts) {
    const root = document.querySelector('.app') || document.body;
    const close = () => { m.remove(); if (opts && opts.onclose) opts.onclose(); };
    const m = h('div', { class: 'menu', onclick: (e) => { if (e.target === m) close(); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-label': title || 'Меню' }, title ? h('h2', null, title) : null, content));
    root.appendChild(m);
    m.close = close;
    return m;
  };
  DM.option = (label, fn, cls) => h('button', { class: 'opt ' + (cls || ''), type: 'button', onclick: fn }, label);

  /* ---------- websocket ---------- */
  // The socket is opened with a one-time ticket obtained over the authorised REST API, so no token ever sits in a URL.
  let ws, wsTimer, wsTry = 0, wsWanted = false, wsBusy = false;
  DM.wsHandlers = {};
  DM.connectWs = async function () {
    wsWanted = true;
    if (wsBusy || (ws && (ws.readyState === 0 || ws.readyState === 1))) return;
    wsBusy = true;
    const retry = () => { clearTimeout(wsTimer); wsTimer = setTimeout(DM.connectWs, Math.min(15000, 800 * Math.pow(2, wsTry++))); };
    try {
      const { ticket } = await DM.post('/auth/ws-ticket');
      if (!wsWanted) return;
      const origin = DM.base || location.origin;
      ws = new WebSocket(origin.replace(/^http/, 'ws') + '/ws?ticket=' + encodeURIComponent(ticket));
      ws.onopen = () => { wsTry = 0; DM.setNet(true); if (DM.wsHandlers.open) DM.wsHandlers.open(); };
      ws.onmessage = (ev) => { let d; try { d = JSON.parse(ev.data); } catch (e) { return; } const f = DM.wsHandlers[d.t]; if (f) f(d); };
      ws.onclose = (ev) => {
        if (!wsWanted) return;
        if (ev.code === 4001) { DM.refreshSession().then((ok) => { if (ok) DM.connectWs(); else if (DM.onUnauthorized) DM.onUnauthorized(); }).catch(retry); return; }
        retry();
      };
    } catch (e) { if (wsWanted && e.status !== 401) retry(); }
    finally { wsBusy = false; }
  };
  DM.wsSend = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
  DM.wsOpen = () => !!ws && ws.readyState === 1;
  DM.closeWs = () => { wsWanted = false; clearTimeout(wsTimer); if (ws) { try { ws.close(); } catch (e) {} ws = null; } };
  // Coming back to the app: reconnect at once instead of waiting for the backoff timer.
  DM.onBackOnline = () => { if (wsWanted && !DM.wsOpen()) { wsTry = 0; DM.connectWs(); } };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && wsWanted && !DM.wsOpen()) { wsTry = 0; DM.connectWs(); } });
})();
