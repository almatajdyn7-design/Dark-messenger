/* DARK MESSENGER 0.5.0 (stage 1): folders, favourites, polls, scheduled send, per-chat settings, wallpapers,
   upload progress, support tickets. Everything here talks to real server routes (see extras.js). */
(function () {
  'use strict';
  const h = DM.h, W = DM.wsHandlers;

  /* ------------------------------------------------------------ error texts */
  const E5 = {
    bad_mute: 'Неверный вариант', bad_wallpaper: 'Эта картинка не подходит для обоев', wallpaper_too_big: 'Картинка для обоев не больше 3 МБ',
    folder_limit: 'Папок не больше 10', folder_name_taken: 'Папка с таким именем уже есть', bad_name: 'Название: от 1 до 30 символов', bad_chats: 'Можно добавлять только свои чаты',
    saved_limit: 'Избранное заполнено: удали что-нибудь', not_saveable: 'Это сообщение нельзя сохранить', bad_time: 'Время: от 15 секунд до 90 дней вперёд',
    too_many_scheduled: 'Слишком много отложенных сообщений', empty: 'Пусто', bad_poll: 'Опрос: вопрос 3–200 символов и от 2 до 10 разных вариантов',
    poll_closed: 'Опрос закрыт', not_poll_chat: 'Опросы доступны в группах и каналах', bad_option: 'Нет такого варианта', single_choice: 'Здесь можно выбрать один вариант',
    too_many_tickets: 'У тебя уже 5 открытых обращений', ticket_closed: 'Обращение закрыто', own_ticket: 'Нельзя отвечать на своё обращение', bad_ttl: 'Нельзя выбрать такой таймер для обычного чата',
  };
  const prevErr = DM.errText;
  DM.errText = (e) => (e && E5[e.code]) || prevErr(e);

  const pad = (n) => String(n).padStart(2, '0');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ------------------------------------------------------------ state */
  DM.prefs = new Map();
  DM.folders = [];
  DM.folderSel = null;     // selected folder id or 'fav'
  async function loadState() {
    try { const r = await DM.get('/chat-prefs'); DM.prefs = new Map(r.prefs.map((p) => [p.chat_id, p])); DM.wallpapers = r.wallpapers; } catch (e) {}
    try { DM.folders = (await DM.get('/folders')).folders; } catch (e) {}
    if (DM.folderSel && DM.folderSel !== 'fav' && !DM.folders.some((f) => f.id === DM.folderSel)) DM.folderSel = null;
    drawBar();
  }
  const refresh0 = DM.refreshChats;
  DM.refreshChats = async function () { const r = await refresh0.apply(this, arguments); await loadState(); DM.renderChatList && DM.renderChatList(); return r; };
  const pref = (id) => DM.prefs.get(id) || {};
  const isMuted = (id) => Number(pref(id).muted_until || 0) > Date.now();

  /* in-app banner respects mute / mentions-only */
  DM.chatQuiet = (m) => {
    const p = pref(m.chat_id); if (!p.muted_until && !p.mentions_only) return false;
    if (isMuted(m.chat_id)) return true;
    if (p.mentions_only) {
      const me = DM.me.username, txt = m.text || '';
      const mention = me && new RegExp('(^|[^\\w])@' + me.replace(/[^\w]/g, '') + '(?![\\w])', 'i').test(txt);
      return !(mention || (m.reply && m.reply.owner_id === DM.me.id));
    }
    return false;
  };

  /* ------------------------------------------------------------ chat list: folders, favourites */
  let bar = null;
  DM.folderBar = () => { bar = h('div', { class: 'fbar' }); drawBar(); return bar; };
  function drawBar() {
    if (!bar) return;
    DM.clear(bar);
    const tab = (id, label) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(DM.folderSel === id), onclick: () => { DM.folderSel = id; drawBar(); DM.renderChatList(); } }, label);
    bar.appendChild(tab(null, 'Все'));
    const hasFav = DM.chats.some((c) => pref(c.id).favorite);
    if (hasFav || DM.folderSel === 'fav') bar.appendChild(tab('fav', '★ Избранные'));
    DM.folders.forEach((f) => bar.appendChild(tab(f.id, f.icon + ' ' + f.name)));
    bar.appendChild(h('button', { class: 'chip', type: 'button', 'aria-label': 'Управление папками', onclick: DM.foldersSheet }, '⚙ Папки'));
  }
  DM.visibleChats = () => {
    let list = DM.chats.slice();
    if (DM.folderSel === 'fav') list = list.filter((c) => pref(c.id).favorite);
    else if (DM.folderSel) { const f = DM.folders.find((x) => x.id === DM.folderSel); const set = new Set(f ? f.chat_ids : []); list = list.filter((c) => set.has(c.id)); }
    // favourites float to the top, order inside the groups is kept
    return list.map((c, i) => [c, i]).sort((a, b) => (pref(b[0].id).favorite ? 1 : 0) - (pref(a[0].id).favorite ? 1 : 0) || a[1] - b[1]).map((x) => x[0]);
  };
  DM.chatMarks = (c) => {
    const p = pref(c.id), out = [];
    if (p.favorite) out.push('★');
    if (isMuted(c.id)) out.push('🔕'); else if (p.mentions_only) out.push('@');
    return out.length ? h('span', { class: 'cmarks', 'aria-label': 'Отметки чата' }, out.join(' ')) : null;
  };

  DM.foldersSheet = async function () {
    const box = h('div');
    const sh = DM.sheet('Папки', box, { onclose: () => { drawBar(); DM.renderChatList && DM.renderChatList(); } });
    const draw = () => {
      DM.clear(box);
      box.appendChild(h('p', { class: 'note' }, 'Папки есть только у тебя: друзья, работа, группы, каналы или свои. До 10 папок.'));
      DM.folders.forEach((f) => box.appendChild(h('button', { class: 'row', type: 'button', onclick: () => folderEdit(f) },
        h('div', { class: 'meta' }, h('b', null, f.icon + ' ' + f.name), h('small', null, f.chat_ids.length + ' чат.')))));
      box.appendChild(h('button', { class: 'btn solid block', type: 'button', style: 'margin-top:10px', onclick: () => folderEdit(null) }, '+ Новая папка'));
    };
    async function folderEdit(f) {
      const name = h('input', { type: 'text', maxlength: 30, placeholder: 'Название папки', value: f ? f.name : '', 'aria-label': 'Название папки' });
      const icons = ['📁', '👥', '💼', '💬', '📢', '⭐', '🎮', '🏠'];
      let icon = f ? f.icon : '📁';
      const ic = h('div', { class: 'chips' }, icons.map((i) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(i === icon), onclick: (e) => { icon = i; ic.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', 'false')); e.currentTarget.setAttribute('aria-pressed', 'true'); } }, i)));
      const chosen = new Set(f ? f.chat_ids : []);
      const list = h('div', { class: 'chips' }, DM.chats.map((c) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(chosen.has(c.id)), onclick: (e) => { const b = e.currentTarget; if (chosen.has(c.id)) { chosen.delete(c.id); b.setAttribute('aria-pressed', 'false'); } else { chosen.add(c.id); b.setAttribute('aria-pressed', 'true'); } } }, c.title)));
      const err = h('div', { class: 'err' });
      const s2 = DM.sheet(f ? 'Папка' : 'Новая папка', h('div', { class: 'stack' }, name, h('div', { class: 'sec' }, 'Значок'), ic, h('div', { class: 'sec' }, 'Чаты в папке'), list, err,
        h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
          try {
            const body = { name: name.value.trim(), icon, chat_ids: [...chosen] };
            if (f) await DM.patch('/folders/' + f.id, body); else await DM.post('/folders', body);
            s2.close(); await loadState(); draw();
          } catch (e) { err.textContent = DM.errText(e); }
        } }, 'Сохранить'),
        f ? h('button', { class: 'btn danger block', type: 'button', onclick: () => DM.confirmSheet('Удалить папку? Сами чаты останутся.', async () => { await DM.del('/folders/' + f.id); s2.close(); await loadState(); draw(); }) }, 'Удалить папку') : null));
    }
    draw();
  };
  W.folders_changed = () => loadState().then(() => DM.renderChatList && DM.renderChatList());
  W.prefs = (d) => { if (d.prefs) { DM.prefs.set(d.prefs.chat_id, d.prefs); DM.renderChatList && DM.renderChatList(); drawBar(); const V = DM.cur && DM.cur(); if (V && V.id === d.prefs.chat_id) applyWallpaper(V); } };

  /* ------------------------------------------------------------ wallpapers */
  const WP_NAMES = { grid: 'Сетка', carbon: 'Карбон', matrix: 'Матрица', aurora: 'Аврора', scan: 'Сканер', plain: 'Чистый', ember: 'Угли', ocean: 'Океан' };
  const wpUrls = {};
  async function applyWallpaper(V) {
    if (!V || !V.box) return;
    const w = pref(V.id).wallpaper || '';
    V.box.className = V.box.className.replace(/\s*\bwp-[\w-]+/g, '');
    V.box.style.backgroundImage = '';
    if (w.startsWith('preset:')) V.box.classList.add('wp-' + w.slice(7));
    else if (w.startsWith('file:')) {
      V.box.classList.add('wp-file');
      const id = w.slice(5);
      try {
        const u = wpUrls[id] || (wpUrls[id] = DM.native ? await DM.mediaBlob('/api/files/' + id) : '/api/files/' + id);
        if ((pref(V.id).wallpaper || '') === w) V.box.style.backgroundImage = 'url("' + u + '")';
      } catch (e) {}
    }
  }
  const onHeader4 = DM.onHeader;
  DM.onHeader = function (V, c) { if (onHeader4) onHeader4.apply(this, arguments); applyWallpaper(V); };

  /* ------------------------------------------------------------ per-chat settings block */
  async function setPref(c, patch, after) {
    try { const r = await DM.put('/chats/' + c.id + '/prefs', patch); DM.prefs.set(c.id, r.prefs); DM.renderChatList && DM.renderChatList(); after && after(); }
    catch (e) { DM.toast(DM.errText(e)); }
  }
  DM.chatPrefsBlock = function (c, box) {
    const wrap = h('div'); box.appendChild(wrap);
    const draw = () => {
      DM.clear(wrap);
      const p = pref(c.id);
      wrap.appendChild(h('div', { class: 'sec' }, 'Мои настройки чата'));
      const muteLabel = isMuted(c.id) ? (Number(p.muted_until) > 8e15 ? 'выключены навсегда' : 'выключены до ' + DM.fmtDate(p.muted_until) + ' ' + DM.fmtTime(p.muted_until)) : 'включены';
      wrap.appendChild(h('button', { class: 'row', type: 'button', onclick: () => muteSheet(c, draw) }, h('div', { class: 'meta' }, h('b', null, '🔔 Уведомления'), h('small', null, muteLabel))));
      wrap.appendChild(toggleRow('@ Только упоминания и ответы мне', !!p.mentions_only, (v) => setPref(c, { mentions_only: v }, draw)));
      wrap.appendChild(toggleRow('★ Избранный чат (всегда сверху)', !!p.favorite, (v) => setPref(c, { favorite: v }, draw)));
      wrap.appendChild(h('button', { class: 'row', type: 'button', onclick: () => wallpaperSheet(c, draw) }, h('div', { class: 'meta' }, h('b', null, '🖼 Обои чата'), h('small', null, wpLabel(p.wallpaper)))));
      if (DM.folders.length) {
        wrap.appendChild(h('div', { class: 'sec' }, 'Папки'));
        wrap.appendChild(h('div', { class: 'chips' }, DM.folders.map((f) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(f.chat_ids.includes(c.id)), onclick: async () => {
          try { await DM.patch('/folders/' + f.id, f.chat_ids.includes(c.id) ? { remove: [c.id] } : { add: [c.id] }); await loadState(); draw(); } catch (e) { DM.toast(DM.errText(e)); }
        } }, f.icon + ' ' + f.name))));
      }
      const canTtl = c.type === 'dm' || ['owner', 'admin'].includes(c.my_role) || DM.has('*');
      if (!c.secret && canTtl) wrap.appendChild(h('button', { class: 'row', type: 'button', onclick: () => autoDelSheet(c, draw) }, h('div', { class: 'meta' }, h('b', null, '🗑 Автоудаление сообщений'), h('small', null, c.ttl_seconds ? 'через ' + ttlName(c.ttl_seconds) : 'выключено'))));
    };
    draw();
  };
  const ttlName = (s) => ({ 3600: '1 час', 86400: '1 день', 604800: '7 дней', 2592000: '30 дней' }[s] || s + ' с');
  function toggleRow(label, on, fn) {
    const cb = h('input', { type: 'checkbox', onchange: () => fn(cb.checked) }); cb.checked = on;
    return h('label', { class: 'row' }, h('div', { class: 'meta' }, h('b', null, label)), cb);
  }
  function wpLabel(w) { return !w ? 'по умолчанию' : w.startsWith('preset:') ? (WP_NAMES[w.slice(7)] || w.slice(7)) : 'своя картинка'; }
  function muteSheet(c, after) {
    const ch = [['off', 'Включить уведомления'], ['1h', 'Выключить на 1 час'], ['8h', 'На 8 часов'], ['1d', 'На 1 день'], ['7d', 'На 7 дней'], ['forever', 'Навсегда']];
    const sh = DM.sheet('Уведомления', h('div', null, ch.map(([k, l]) => DM.option(l, () => { sh.close(); setPref(c, { mute: k }, after); }))));
  }
  function autoDelSheet(c, after) {
    const ch = [[null, 'Выключить'], [3600, '1 час'], [86400, '1 день'], [604800, '7 дней'], [2592000, '30 дней']];
    const sh = DM.sheet('Автоудаление', h('div', null, h('p', { class: 'note' }, 'Новые сообщения исчезнут у всех участников через выбранное время. Уже написанные не трогаются.'),
      ch.map(([v, l]) => DM.option(l, async () => { try { await DM.patch('/chats/' + c.id + '/ttl', { ttl_seconds: v }); c.ttl_seconds = v; sh.close(); after(); DM.refreshChats(); } catch (e) { DM.toast(DM.errText(e)); } }))));
  }
  function wallpaperSheet(c, after) {
    const box = h('div');
    const sh = DM.sheet('Обои чата', box);
    const ids = DM.wallpapers || Object.keys(WP_NAMES);
    box.appendChild(h('div', { class: 'wpgrid' }, ids.map((id) => h('button', { class: 'wpitem wp-' + id, type: 'button', 'aria-label': WP_NAMES[id] || id, onclick: () => { sh.close(); setPref(c, { wallpaper: 'preset:' + id }, () => { after(); applyWallpaper(DM.cur()); }); } }, h('span', null, WP_NAMES[id] || id)))));
    const fi = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async () => {
      const f = fi.files[0]; if (!f) return;
      if (f.size > 3 * 1024 * 1024) return DM.toast('Картинка не больше 3 МБ');
      try { const up = await DM.upload('/files?name=' + encodeURIComponent('wallpaper-' + f.name), f, f.name); sh.close(); setPref(c, { wallpaper: 'file:' + up.file.id }, () => { after(); applyWallpaper(DM.cur()); }); }
      catch (e) { DM.toast(DM.errText(e)); }
    } });
    box.appendChild(fi);
    box.appendChild(h('button', { class: 'btn block', type: 'button', style: 'margin-top:10px', onclick: () => fi.click() }, '📷 Своя картинка'));
    box.appendChild(h('button', { class: 'btn block', type: 'button', style: 'margin-top:6px', onclick: () => { sh.close(); setPref(c, { wallpaper: '' }, () => { after(); applyWallpaper(DM.cur()); }); } }, 'Сбросить'));
  }
  DM.dmInfo = function (c) {
    const box = h('div');
    const sh = DM.sheet(c.title, box);
    box.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => { sh.close(); DM.userCard(c.peer.id); } }, '👤 Открыть профиль'));
    DM.chatPrefsBlock(c, box);
  };

  /* ------------------------------------------------------------ upload with progress */
  DM.upload = function (path, file, label) {
    return new Promise((resolve, reject) => {
      const bar = h('div', { class: 'upbar', role: 'status' }), fill = h('i'), txt = h('span', null, 'Загрузка…');
      let xhr; const cancel = h('button', { type: 'button', 'aria-label': 'Отменить загрузку', onclick: () => { if (xhr) xhr.abort(); } }, '✕');
      bar.append(h('div', { class: 'upname' }, (label || file.name || 'файл')), h('div', { class: 'uptrack' }, fill), txt, cancel);
      document.body.appendChild(bar);
      const done = () => bar.remove();
      const go = (retry) => {
        xhr = new XMLHttpRequest();
        xhr.open('POST', DM.base + '/api' + path);
        xhr.setRequestHeader('x-dm', '1');
        xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
        if (DM.native) { xhr.setRequestHeader('x-dm-client', 'native'); if (DM.tokens) xhr.setRequestHeader('authorization', 'Bearer ' + DM.tokens.access_token); }
        xhr.withCredentials = !DM.native;
        xhr.timeout = 300000;
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) { const p = Math.round(e.loaded / e.total * 100); fill.style.width = p + '%'; txt.textContent = p + '%'; } };
        xhr.onload = async () => {
          let j = null; try { j = JSON.parse(xhr.responseText); } catch (e) {}
          if (xhr.status === 401 && retry && (await DM.refreshSession().catch(() => false))) return go(false);
          done();
          if (xhr.status >= 200 && xhr.status < 300) resolve(j);
          else reject(Object.assign(new Error((j && j.error) || 'error'), { status: xhr.status, code: j && j.error, data: j }));
        };
        xhr.onerror = () => { done(); reject(Object.assign(new Error('Нет связи с сервером'), { code: 'offline' })); };
        xhr.ontimeout = () => { done(); reject(Object.assign(new Error('Сервер не отвечает'), { code: 'offline' })); };
        xhr.onabort = () => { done(); reject(Object.assign(new Error('Загрузка отменена'), { code: 'cancelled' })); };
        xhr.send(file);
      };
      go(true);
    });
  };
  const prevErr2 = DM.errText;
  DM.errText = (e) => (e && e.code === 'cancelled') ? 'Загрузка отменена' : prevErr2(e);

  /* ------------------------------------------------------------ attach menu, polls, scheduled */
  DM.attachMenu = function (pickFile) {
    const V = DM.cur(); if (!V) return pickFile();
    const c = V.chat;
    const sh = DM.sheet('Прикрепить', h('div', null,
      DM.option('📎 Файл, фото, видео', () => { sh.close(); pickFile(); }),
      (c.type === 'group' || c.type === 'channel') ? DM.option('📊 Опрос', () => { sh.close(); pollCreate(c); }) : null,
      DM.option('⏰ Отправить позже', () => { sh.close(); scheduleSheet(V); }),
      DM.option('🗓 Отложенные в этом чате', () => { sh.close(); DM.scheduledSheet(c.id); })));
  };
  function pollCreate(c) {
    const q = h('input', { type: 'text', maxlength: 200, placeholder: 'Вопрос', 'aria-label': 'Вопрос' });
    const opts = h('div', { class: 'stack' });
    const add = () => { if (opts.children.length < 10) opts.appendChild(h('input', { type: 'text', maxlength: 100, placeholder: 'Вариант ' + (opts.children.length + 1), 'aria-label': 'Вариант' })); };
    add(); add();
    const multi = h('input', { type: 'checkbox' }), anon = h('input', { type: 'checkbox' }); anon.checked = true;
    const hours = h('select', { 'aria-label': 'Срок' }, [['', 'Без срока'], ['1', '1 час'], ['24', '1 день'], ['168', '7 дней']].map(([v, l]) => h('option', { value: v }, l)));
    const err = h('div', { class: 'err' });
    const sh = DM.sheet('Новый опрос', h('div', { class: 'stack' }, q, opts,
      h('button', { class: 'btn block', type: 'button', onclick: add }, '+ вариант'),
      h('label', { class: 'row' }, h('div', { class: 'meta' }, h('b', null, 'Несколько ответов')), multi),
      h('label', { class: 'row' }, h('div', { class: 'meta' }, h('b', null, 'Анонимный'), h('small', null, 'Если выключить, будет видно, кто как проголосовал')), anon),
      h('label', null, h('small', null, 'Закрыть через'), hours), err,
      h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
        const options = [...opts.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean);
        try {
          const body = { question: q.value.trim(), options, multiple: multi.checked, anonymous: anon.checked };
          if (hours.value) body.closes_in_hours = Number(hours.value);
          await DM.post('/chats/' + c.id + '/polls', body); sh.close();
        } catch (e) { err.textContent = DM.errText(e); }
      } }, 'Создать опрос')));
  }
  function scheduleSheet(V) {
    const c = V.chat;
    const text = h('textarea', { rows: 3, maxlength: 4000, placeholder: 'Текст сообщения', 'aria-label': 'Текст' }); text.value = V.ta ? V.ta.value : '';
    const dt = h('input', { type: 'datetime-local', 'aria-label': 'Когда отправить' });
    const set = (ms) => { const d = new Date(ms); dt.value = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
    set(Date.now() + 3600000);
    const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); };
    const err = h('div', { class: 'err' });
    const sh = DM.sheet('Отправить позже', h('div', { class: 'stack' }, text,
      h('div', { class: 'chips' }, [['+10 мин', () => Date.now() + 600000], ['+1 час', () => Date.now() + 3600000], ['Завтра 9:00', tomorrow]].map(([l, f]) => h('button', { class: 'chip', type: 'button', onclick: () => set(f()) }, l))),
      dt, err,
      h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
        try {
          const at = new Date(dt.value).getTime();
          if (!at) throw Object.assign(new Error('x'), { code: 'bad_time' });
          await DM.post('/chats/' + c.id + '/schedule', { text: text.value.trim(), send_at: at, reply_to: V.reply ? V.reply.id : undefined });
          if (V.ta && V.ta.value === text.value) V.ta.value = '';
          sh.close(); DM.toast('Запланировано на ' + DM.fmtDate(at) + ' ' + DM.fmtTime(at));
        } catch (e) { err.textContent = DM.errText(e); }
      } }, 'Запланировать')));
  }
  const ST = { pending: 'ждёт', sending: 'отправляется', sent: 'отправлено', failed: 'не удалось', cancelled: 'отменено' };
  DM.scheduledSheet = async function (chatId) {
    const box = h('div', null, h('p', { class: 'note' }, 'Загрузка…'));
    const sh = DM.sheet('Отложенные сообщения', box);
    const draw = async () => {
      let r; try { r = await DM.get('/scheduled' + (chatId ? '?chat_id=' + chatId : '')); } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); return; }
      DM.clear(box);
      const list = r.scheduled.filter((x) => x.status === 'pending' || x.status === 'failed' || x.status === 'sending');
      if (!list.length) box.appendChild(h('p', { class: 'note' }, 'Ничего не запланировано.'));
      list.forEach((x) => {
        const chat = DM.chats.find((c) => c.id === x.chat_id);
        box.appendChild(h('div', { class: 'row' }, h('div', { class: 'meta' }, h('b', null, (chat ? chat.title + ' · ' : '') + DM.fmtDate(x.send_at) + ' ' + DM.fmtTime(x.send_at)), h('small', null, (x.text || '(файл)') + ' — ' + ST[x.status] + (x.error ? ' (' + x.error + ')' : ''))),
          x.status !== 'sending' ? h('button', { class: 'btn danger', type: 'button', onclick: async () => { try { await DM.del('/scheduled/' + x.id); draw(); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Отменить') : null));
      });
    };
    draw();
    DM._schedRedraw = () => { if (box.isConnected) draw(); };
  };
  W.scheduled_update = (d) => { DM._schedRedraw && DM._schedRedraw(); if (d.status === 'sent') DM.toast('⏰ Отложенное сообщение отправлено'); else if (d.status === 'failed') DM.toast('⏰ Не удалось отправить отложенное сообщение'); };

  /* poll bubble */
  const polls = new Map();
  DM.pollView = function (m) {
    const wrap = h('div', { class: 'poll' });
    let sel = new Set((m.poll.mine || []));
    const draw = () => {
      const p = m.poll; DM.clear(wrap);
      const voted = (p.mine || []).length > 0, show = voted || p.closed;
      wrap.appendChild(h('b', { class: 'pq' }, '📊 ' + p.question));
      wrap.appendChild(h('small', { class: 'pmeta' }, (p.anonymous ? 'Анонимный' : 'Открытый') + (p.multiple ? ' · несколько ответов' : '') + (p.closed ? ' · закрыт' : p.closes_at ? ' · до ' + DM.fmtDate(p.closes_at) + ' ' + DM.fmtTime(p.closes_at) : '')));
      p.options.forEach((o) => {
        const pc = p.total_voters ? Math.round(o.votes / p.total_voters * 100) : 0;
        const on = sel.has(o.id);
        wrap.appendChild(h('button', { class: 'popt', type: 'button', disabled: p.closed, 'aria-pressed': String(on), onclick: async (e) => {
          e.stopPropagation();
          if (p.multiple) { if (on) sel.delete(o.id); else sel.add(o.id); draw(); return; }
          try { await vote([o.id]); } catch (er) { DM.toast(DM.errText(er)); }
        } }, h('i', { style: 'width:' + (show ? pc : 0) + '%' }), h('span', { class: 'ot' }, (on ? '✓ ' : '') + o.text), show ? h('span', { class: 'op' }, o.votes + ' · ' + pc + '%') : null));
      });
      wrap.appendChild(h('small', { class: 'pmeta' }, 'Проголосовало: ' + p.total_voters));
      const row = h('div', { class: 'prow' });
      if (p.multiple && !p.closed) row.appendChild(h('button', { class: 'btn solid', type: 'button', onclick: async (e) => { e.stopPropagation(); try { await vote([...sel]); } catch (er) { DM.toast(DM.errText(er)); } } }, 'Голосовать'));
      if (voted && !p.closed) row.appendChild(h('button', { class: 'btn', type: 'button', onclick: async (e) => { e.stopPropagation(); try { await vote([]); } catch (er) { DM.toast(DM.errText(er)); } } }, 'Отозвать голос'));
      if (!p.anonymous && p.total_voters) row.appendChild(h('button', { class: 'btn', type: 'button', onclick: (e) => { e.stopPropagation(); votersSheet(p); } }, 'Кто голосовал'));
      if (row.children.length) wrap.appendChild(row);
    };
    async function vote(ids) { const r = await DM.post('/polls/' + m.poll.id + '/vote', { option_ids: ids }); m.poll = r.poll; sel = new Set(m.poll.mine || []); draw(); }
    wrap._set = (np) => { m.poll = np; sel = new Set(np.mine || []); draw(); };
    polls.set(m.poll.id, wrap);
    draw();
    return wrap;
  };
  W.poll_update = (d) => { const w = polls.get(d.poll.id); if (w && w.isConnected) w._set(d.poll); };
  async function votersSheet(p) {
    const box = h('div', null, h('p', { class: 'note' }, 'Загрузка…'));
    DM.sheet('Кто голосовал', box);
    try {
      DM.clear(box);
      for (const o of p.options) {
        const r = await DM.get('/polls/' + p.id + '/voters?option_id=' + o.id);
        box.appendChild(h('div', { class: 'sec' }, o.text + ' · ' + o.votes));
        if (!r.voters.length) box.appendChild(h('small', { style: 'color:var(--muted)' }, 'Никто'));
        r.voters.forEach((u) => box.appendChild(h('div', { class: 'row' }, DM.avatar(u), h('div', { class: 'meta' }, h('b', null, u.display_name)))));
      }
    } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
  }

  /* ------------------------------------------------------------ favourites screen */
  const SAVED_FILTERS = [['all', 'Все'], ['text', 'Тексты'], ['image', 'Фото'], ['video', 'Видео'], ['voice', 'Голос'], ['file', 'Файлы'], ['link', 'Ссылки'], ['note', 'Заметки']];
  DM.savedScreen = function () {
    let kind = 'all', q = '';
    const list = h('div'), more = h('button', { class: 'btn block', type: 'button', hidden: true }, 'Ещё');
    const search = h('input', { type: 'search', placeholder: 'Поиск в избранном', 'aria-label': 'Поиск в избранном' });
    const chips = h('div', { class: 'chips', style: 'margin:6px 0' }, SAVED_FILTERS.map(([k, l]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(k === kind), onclick: (e) => { kind = k; chips.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', 'false')); e.currentTarget.setAttribute('aria-pressed', 'true'); load(true); } }, l)));
    const note = h('textarea', { rows: 2, maxlength: 4000, placeholder: 'Новая заметка или ссылка для себя', 'aria-label': 'Заметка' });
    const sh = DM.sheet('⭐ Избранное', h('div', { class: 'stack' }, h('div', { class: 'row', style: 'border:0;align-items:flex-end' }, note, h('button', { class: 'btn solid', type: 'button', onclick: async () => {
      const t = note.value.trim(); if (!t) return;
      try { await DM.post('/saved/note', { text: t }); note.value = ''; load(true); } catch (e) { DM.toast(DM.errText(e)); }
    } }, 'Сохранить')), search, chips, list, more));
    let last = null, tm;
    search.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(() => { q = search.value.trim(); load(true); }, 300); });
    more.onclick = () => load(false);
    async function load(reset) {
      if (reset) { DM.clear(list); last = null; }
      try {
        const r = await DM.get('/saved?kind=' + kind + '&q=' + encodeURIComponent(q) + (last ? '&before=' + last : ''));
        if (reset && !r.items.length) list.appendChild(h('p', { class: 'note' }, 'Пусто. Нажми на сообщение в любом чате → «⭐ В избранное».'));
        r.items.forEach((it) => { last = it.id; list.appendChild(item(it)); });
        more.hidden = !r.has_more;
      } catch (e) { list.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    }
    function item(it) {
      const url = it.file ? '/api/files/' + it.file.id : null;
      const body = [];
      if (it.file && it.kind === 'image') body.push(DM.setSrc(h('img', { alt: it.file.name, loading: 'lazy', style: 'max-width:100%;border-radius:8px' }), url));
      else if (it.file && it.kind === 'video') body.push(DM.setSrc(h('video', { controls: true, preload: 'metadata', playsinline: true, style: 'max-width:100%' }), url));
      else if (it.file && (it.kind === 'voice' || it.kind === 'audio')) body.push(DM.setSrc(h('audio', { controls: true, preload: 'none' }), url));
      else if (it.file) body.push(h('button', { class: 'btn', type: 'button', onclick: () => DM.downloadFile(url, it.file.name) }, '⬇ ' + it.file.name));
      if (it.text) body.push(h('div', { style: 'white-space:pre-wrap;word-break:break-word' }, it.text));
      const el = h('div', { class: 'saved' }, h('small', { style: 'color:var(--muted)' }, (it.from_name ? it.from_name + ' · ' : '') + (it.chat_title ? it.chat_title + ' · ' : '') + DM.fmtDate(it.created_at)), ...body,
        h('button', { class: 'btn danger', type: 'button', onclick: () => DM.confirmSheet('Убрать из избранного?', async () => { await DM.del('/saved/' + it.id); el.remove(); }) }, 'Убрать'));
      return el;
    }
    load(true);
  };

  /* ------------------------------------------------------------ media search */
  DM.mediaSearch = function () {
    let kind = 'image', q = '';
    const list = h('div'), more = h('button', { class: 'btn block', type: 'button', hidden: true }, 'Ещё');
    const KS = [['image', 'Фото'], ['video', 'Видео'], ['file', 'Файлы'], ['voice', 'Голос'], ['link', 'Ссылки']];
    const search = h('input', { type: 'search', placeholder: 'Название файла или текст', 'aria-label': 'Поиск' });
    const chips = h('div', { class: 'chips', style: 'margin:6px 0' }, KS.map(([k, l]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(k === kind), onclick: (e) => { kind = k; chips.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', 'false')); e.currentTarget.setAttribute('aria-pressed', 'true'); load(true); } }, l)));
    DM.sheet('🔎 Поиск по медиа', h('div', { class: 'stack' }, search, chips, list, more));
    let last = null, tm;
    search.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(() => { q = search.value.trim(); load(true); }, 300); });
    more.onclick = () => load(false);
    async function load(reset) {
      if (reset) { DM.clear(list); last = null; }
      try {
        const r = await DM.get('/search/media?kind=' + kind + '&q=' + encodeURIComponent(q) + (last ? '&before=' + last : ''));
        if (reset && !r.results.length) list.appendChild(h('p', { class: 'note' }, 'Ничего не найдено.'));
        r.results.forEach((x) => {
          last = x.id || x.message_id || last;
          const f = x.file;
          list.appendChild(h('button', { class: 'row', type: 'button', onclick: () => DM.openChat(x.chat.id) },
            h('div', { class: 'meta' }, h('b', null, f ? f.name : (x.text || '').slice(0, 80)), h('small', null, (x.chat ? x.chat.title : '') + ' · ' + DM.fmtDate(x.created_at)))));
        });
        more.hidden = !r.has_more;
      } catch (e) { list.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    }
    load(true);
  };

  /* ------------------------------------------------------------ support */
  const TS = { open: 'открыто', answered: 'есть ответ', closed: 'закрыто' };
  DM.supportSheet = async function () {
    const box = h('div', null, h('p', { class: 'note' }, 'Загрузка…'));
    const sh = DM.sheet('🎧 Поддержка', box);
    async function draw() {
      try {
        const r = await DM.get('/tickets'); DM.clear(box);
        box.appendChild(h('button', { class: 'btn solid block', type: 'button', onclick: newTicket }, '+ Новое обращение'));
        if (!r.tickets.length) box.appendChild(h('p', { class: 'note' }, 'Обращений пока нет. Напиши, если что-то сломалось, или нужна помощь с аккаунтом.'));
        r.tickets.forEach((t) => box.appendChild(h('button', { class: 'row', type: 'button', onclick: () => thread(t.id, false) }, h('div', { class: 'meta' }, h('b', null, '#' + t.id + ' ' + t.subject), h('small', null, t.category_label + ' · ' + TS[t.status])))));
      } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    }
    async function newTicket() {
      let cats = []; try { cats = (await DM.get('/ticket-categories')).categories; } catch (e) {}
      const subj = h('input', { type: 'text', maxlength: 100, placeholder: 'Тема', 'aria-label': 'Тема' });
      const cat = h('select', { 'aria-label': 'Категория' }, cats.map((c) => h('option', { value: c.id }, c.name)));
      const text = h('textarea', { rows: 5, maxlength: 4000, placeholder: 'Опиши, что случилось', 'aria-label': 'Описание' });
      const err = h('div', { class: 'err' });
      const s2 = DM.sheet('Новое обращение', h('div', { class: 'stack' }, subj, cat, text, err, h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
        try { const r = await DM.post('/tickets', { subject: subj.value.trim(), category: cat.value, text: text.value.trim() }); s2.close(); draw(); thread(r.ticket.id, false); } catch (e) { err.textContent = DM.errText(e); }
      } }, 'Отправить')));
    }
    draw();
    DM._ticketRedraw = () => { if (box.isConnected) draw(); };
  };
  DM.ticketThread = (id, staff) => thread(id, staff);
  async function thread(id, staff) {
    const base = staff ? '/staff/tickets/' : '/tickets/';
    const box = h('div', null, h('p', { class: 'note' }, 'Загрузка…'));
    const sh = DM.sheet('Обращение #' + id, box);
    async function draw(t) {
      try {
        t = t || (await DM.get(base + id)).ticket; DM.clear(box);
        box.appendChild(h('div', null, h('b', null, t.subject), h('small', { style: 'display:block;color:var(--muted)' }, t.category_label + ' · ' + TS[t.status] + (t.user ? ' · ' + t.user.display_name + ' @' + t.user.username : ''))));
        t.messages.forEach((m) => box.appendChild(h('div', { class: 'tmsg' + (m.is_staff ? ' staff' : '') }, h('small', null, (m.is_staff ? '🎧 ' + (m.staff_name || 'Поддержка') : m.author) + ' · ' + DM.fmtDate(m.created_at) + ' ' + DM.fmtTime(m.created_at)), h('div', { style: 'white-space:pre-wrap;word-break:break-word' }, m.text))));
        if (t.status !== 'closed' || staff) {
          const ta = h('textarea', { rows: 3, maxlength: 4000, placeholder: staff ? 'Ответ пользователю' : 'Сообщение', 'aria-label': 'Ответ' });
          const err = h('div', { class: 'err' });
          const send = async (close) => { if (!ta.value.trim()) return; try { const r = await DM.post(base + id + '/reply', staff ? { text: ta.value.trim(), close: !!close } : { text: ta.value.trim() }); draw(r.ticket); } catch (e) { err.textContent = DM.errText(e); } };
          box.appendChild(h('div', { class: 'stack', style: 'margin-top:10px' }, ta, err, h('button', { class: 'btn solid block', type: 'button', onclick: () => send(false) }, 'Отправить'),
            staff ? h('button', { class: 'btn block', type: 'button', onclick: () => send(true) }, 'Ответить и закрыть') : null,
            !staff && t.status !== 'closed' ? h('button', { class: 'btn danger block', type: 'button', onclick: () => DM.confirmSheet('Закрыть обращение?', async () => { const r = await DM.post('/tickets/' + id + '/close'); draw(r.ticket); }) }, 'Закрыть обращение') : null));
        } else box.appendChild(h('p', { class: 'note' }, 'Обращение закрыто.'));
        DM._ticketOpen = { id, staff, draw: () => draw() };
      } catch (e) { DM.clear(box); box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    }
    draw();
  }
  DM.staffTickets = async function () {
    const box = h('div'), st = { v: 'open' };
    DM.sheet('🎧 Обращения', box);
    const draw = async () => {
      DM.clear(box);
      box.appendChild(h('div', { class: 'chips' }, [['open', 'Новые'], ['answered', 'С ответом'], ['closed', 'Закрытые'], ['all', 'Все']].map(([k, l]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(st.v === k), onclick: () => { st.v = k; draw(); } }, l))));
      try {
        const r = await DM.get('/staff/tickets?status=' + st.v);
        if (!r.tickets.length) box.appendChild(h('p', { class: 'note' }, 'Пусто.'));
        r.tickets.forEach((t) => box.appendChild(h('button', { class: 'row', type: 'button', onclick: () => thread(t.id, true) }, h('div', { class: 'meta' }, h('b', null, '#' + t.id + ' ' + t.subject), h('small', null, (t.user ? t.user.display_name + ' · ' : '') + t.category_label + ' · ' + TS[t.status])))));
      } catch (e) { box.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
    };
    draw(); DM._staffRedraw = () => { if (box.isConnected) draw(); };
  };
  W.ticket_update = (d) => {
    DM._ticketRedraw && DM._ticketRedraw(); DM._staffRedraw && DM._staffRedraw();
    const o = DM._ticketOpen; if (o && o.id === (d.id || d.ticket_id)) o.draw();
    if (d.status === 'answered') DM.toast('🎧 Поддержка ответила на обращение');
  };
  W.ticket_new = () => { DM.toast('🎧 Новое обращение в поддержку'); DM._staffRedraw && DM._staffRedraw(); };

  /* ------------------------------------------------------------ profile hub buttons */
  const pe = DM.profileExtras;
  DM.profileExtras = async function (host) {
    await pe.apply(this, arguments);
    if (DM.me.support) return;
    const bt = (l, fn) => h('button', { class: 'btn block', type: 'button', onclick: fn }, l);
    host.appendChild(h('div', { class: 'card4', style: 'margin-top:8px' }, h('div', { class: 'sec' }, 'Инструменты'),
      h('div', { class: 'grid2' }, bt('⭐ Избранное', DM.savedScreen), bt('🔎 Поиск медиа', DM.mediaSearch), bt('⏰ Отложенные', () => DM.scheduledSheet()), bt('📁 Папки', DM.foldersSheet), bt('🎧 Поддержка', DM.supportSheet),
        DM.has('reports.manage') ? bt('🛎 Обращения', DM.staffTickets) : null)));
  };
})();
