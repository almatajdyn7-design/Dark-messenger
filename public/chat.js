'use strict';
// Chat screen: messages, composer, voice, files, message actions, chat/user info.
(function () {
  const DM = window.DM, h = DM.h;
  let V = null;
  const EMOJI = ['👍', '❤️', '🔥', '😂', '😮', '😢'];
  const coarse = window.matchMedia && matchMedia('(pointer:coarse)').matches;

  DM.refreshChats = async function () {
    if (DM.me && DM.me.support) return;
    try { DM.chats = (await DM.get('/chats')).chats; } catch (e) { return; }
    DM.updateBadge && DM.updateBadge();
    DM.renderChatList && DM.renderChatList();
  };
  DM.sortChats = () => DM.chats.sort((a, b) => ((b.last ? b.last.created_at : b.created_at) - (a.last ? a.last.created_at : a.created_at)));
  // Android app: a system notification through the LocalNotifications plugin while the app is in the background.
  // Browser: the Notification API. When the app is in front, a toast is shown instead.
  const LN = DM.plugin('LocalNotifications');
  let notifId = 1, appActive = true;
  const AppPlugin = DM.plugin('App');
  if (AppPlugin && AppPlugin.addListener) AppPlugin.addListener('appStateChange', (st) => { appActive = !!st.isActive; if (appActive && DM.onBackOnline) DM.onBackOnline(); });
  DM.notifyPermission = async () => {
    if (LN) { try { const r = await LN.requestPermissions(); if (r.display === 'granted') { await LN.createChannel({ id: 'messages', name: 'Сообщения', importance: 4, visibility: 0, lights: true, lightColor: '#39FF88' }).catch(() => {}); } return r.display === 'granted'; } catch (e) { return false; } }
    if ('Notification' in window) { if (Notification.permission === 'default') await Notification.requestPermission(); return Notification.permission === 'granted'; }
    return false;
  };
  // Push when the app is closed (Firebase). The server tells whether push is configured; if not, nothing is requested.
  const PN = DM.plugin('PushNotifications');
  let pushWired = false;
  DM.registerPush = async function () {
    if (!PN || !DM.me || DM.me.support) return;
    try {
      const st = await DM.get('/push/status');
      if (!st.enabled) return;
      if (!pushWired) {
        pushWired = true;
        PN.addListener('registration', (t) => { if (t && t.value) DM.post('/push/register', { token: t.value }).catch(() => {}); });
        PN.addListener('registrationError', () => {});
        PN.addListener('pushNotificationActionPerformed', (a) => {
          const id = a && a.notification && a.notification.data && Number(a.notification.data.chat_id);
          if (id && DM.openChat) DM.openChat(id);
        });
      }
      const perm = await PN.requestPermissions();
      if (perm.receive === 'granted') await PN.register();
    } catch (e) { /* push is optional: the app keeps working through the open connection */ }
  };
  DM.notify = function (title, body, tag) {
    if (!DM.me || !DM.me.notif_enabled) return;
    const away = document.hidden || !appActive;
    if (away && LN) { LN.schedule({ notifications: [{ id: (notifId = (notifId % 2000000000) + 1), title, body, channelId: 'messages', group: tag }] }).catch(() => {}); return; }
    if (away && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(title, { body, icon: '/icon.svg', tag }); return; } catch (e) {}
    }
    if (!away) DM.toast(title + ': ' + body);
  };
  DM.askText = function (title, placeholder, okLabel, cb) {
    const inp = h('input', { type: 'text', placeholder, maxlength: 300 });
    const err = h('div', { class: 'err' });
    const m = DM.sheet(title, h('div', { class: 'stack' }, inp, err, h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
      const v = inp.value.trim(); if (!v) return;
      try { await cb(v); m.close(); } catch (e) { err.textContent = DM.errText(e); }
    } }, okLabel)));
    setTimeout(() => inp.focus(), 50);
  };

  /* ---------------- opening / closing ---------------- */
  DM.cur = () => V;
  DM.openChat = (id) => { DM.chatPushed = true; location.hash = '#/chat/' + id; };
  DM.closeChat = () => { if (DM.chatPushed && history.length > 1) history.back(); else location.replace('#/' + DM.tab); };
  DM.hideChat = function () {
    if (V && V.stop) V.stop();
    const old = document.querySelector('.chatv'); if (old) old.remove();
    V = null;
  };
  DM.openUserChat = async function (userId) {
    try { const r = await DM.post('/chats/dm', { user_id: userId }); await DM.refreshChats(); DM.openChat(r.chat.id); }
    catch (e) { DM.toast(DM.errText(e)); }
  };

  DM.showChat = async function (id) {
    if (V && V.id === id) return;
    DM.hideChat();
    const app = document.querySelector('.app'); if (!app) return;
    V = { id, chat: DM.chats.find((c) => c.id === id) || null, msgs: [], hasMore: false, reply: null, edit: null, rec: null, lastTyping: 0, joined: true };
    const me = DM.me;

    const title = h('span', { class: 't' }), sub = h('small');
    // voice and video calls exist only in one-to-one chats; the buttons appear when the chat is known to be a DM
    const callBtns = h('span', { class: 'callbtns', hidden: true },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Позвонить', onclick: () => V.chat && DM.startCall(V.chat, false) }, DM.icon('phone')),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Видеозвонок', onclick: () => V.chat && DM.startCall(V.chat, true) }, DM.icon('video')));
    const headAva = h('div');
    const head = h('div', { class: 'chat-head gut' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Назад', onclick: DM.closeChat }, DM.icon('back')),
      headAva,
      h('div', { class: 'meta', onclick: () => chatInfo() }, h('b', null, title), sub),
      callBtns,
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Информация', onclick: () => chatInfo() }, DM.icon('more')));
    const pinned = h('div', { class: 'pinned gut', hidden: true });
    const box = h('div', { class: 'msgs gut', 'aria-live': 'polite' });
    const replyBar = h('div', { class: 'reply-bar gut', hidden: true });
    const ta = h('textarea', { rows: 1, placeholder: 'Сообщение', 'aria-label': 'Сообщение', maxlength: 4000 });
    const actBtn = h('button', { class: 'send', type: 'button' });
    const fileIn = h('input', { type: 'file', hidden: true });
    const composer = h('div', { class: 'composer gut' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Прикрепить', onclick: () => (DM.attachMenu ? DM.attachMenu(() => fileIn.click()) : fileIn.click()) }, DM.icon('clip')),
      h('button', { class: 'icon-btn giftbtn', type: 'button', 'aria-label': 'Подарок', onclick: () => V.chat && V.chat.type === 'dm' && V.chat.peer ? DM.giftFlow(V.chat.peer) : DM.toast('Подарки можно дарить в личных чатах') }, DM.icon('gift')),
      ta, actBtn);
    const bottom = h('div'); bottom.appendChild(composer);
    const root = h('section', { class: 'chatv', 'aria-label': 'Переписка' }, head, pinned, box, replyBar, bottom, fileIn);
    app.appendChild(root);
    Object.assign(V, { root, box, ta, actBtn, replyBar, pinned, title, sub, headAva, composer, bottom, callBtns });

    function setBtn() {
      DM.clear(actBtn);
      if (V.rec) { actBtn.classList.add('rec'); actBtn.appendChild(DM.icon('stop')); actBtn.setAttribute('aria-label', 'Остановить запись'); return; }
      actBtn.classList.remove('rec');
      const has = ta.value.trim().length > 0 || !!V.edit;
      actBtn.appendChild(DM.icon(has ? 'send' : 'mic'));
      actBtn.setAttribute('aria-label', has ? 'Отправить' : 'Записать голосовое');
    }
    V.setBtn = setBtn; setBtn();
    ta.addEventListener('input', () => {
      ta.style.height = 'auto'; ta.style.height = Math.min(120, ta.scrollHeight) + 'px'; setBtn();
      if (Date.now() - V.lastTyping > 2500 && ta.value) { V.lastTyping = Date.now(); DM.wsSend({ t: 'typing', chat_id: V.id }); }
    });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !coarse) { e.preventDefault(); submit(); } });
    actBtn.addEventListener('click', () => {
      if (V.rec) return V.rec.stop();
      if (ta.value.trim() || V.edit) submit(); else toggleRecord();
    });
    fileIn.addEventListener('change', async () => { const f = fileIn.files[0]; fileIn.value = ''; if (f) await sendFile(f, f.name, undefined); });
    box.addEventListener('scroll', () => { if (box.scrollTop < 40 && V.hasMore && !V.loadingMore) loadOlder(); });
    V.stop = () => { if (V.rec) { V.cancelRec = true; try { V.rec.stop(); } catch (e) {} } };

    renderHeader();
    // load details and messages
    try {
      const d = await DM.get('/chats/' + id);
      if (!V || V.id !== id) return;
      V.chat = d.chat; V.joined = d.chat.joined; renderHeader(); renderPinned();
    } catch (e) { DM.toast(DM.errText(e)); DM.closeChat(); return; }
    if (V.joined) {
      try {
        const r = await DM.get('/chats/' + id + '/messages?limit=50');
        if (!V || V.id !== id) return;
        V.msgs = r.messages; V.hasMore = r.has_more; renderMsgs(true); markRead();
      } catch (e) { DM.toast(DM.errText(e)); }
    }
    renderComposerState();
  };

  function renderComposerState() {
    if (!V) return;
    const c = V.chat, mem = c && c.my_role;
    V.bottom.hidden = false; DM.clear(V.bottom);
    if (!V.joined) {
      V.bottom.appendChild(h('div', { class: 'gut', style: 'padding-block:10px' }, h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
        try { await DM.post('/chats/' + V.id + '/join'); const id = V.id; DM.hideChat(); await DM.refreshChats(); DM.showChat(id); } catch (e) { DM.toast(DM.errText(e)); }
      } }, 'Присоединиться')));
    } else if (c && c.type === 'channel' && mem !== 'owner' && mem !== 'admin') {
      V.bottom.appendChild(h('div', { class: 'note gut', style: 'text-align:center;padding-block:10px' }, 'В канале пишут только администраторы'));
    } else if (c && c.type === 'dm' && c.blocked) {
      V.bottom.appendChild(h('div', { class: 'note gut', style: 'text-align:center;padding-block:10px' }, 'Переписка недоступна: один из вас заблокирован'));
    } else V.bottom.appendChild(V.composer);
  }

  function renderHeader() {
    if (!V) return;
    const c = V.chat; if (!c) return;
    V.title.textContent = c.title || 'Чат';
    V.callBtns.hidden = !(c.type === 'dm' && c.peer && !c.peer.is_bot && !c.blocked && !c.secret && DM.callsSupported());
    const gb = V.composer.querySelector('.giftbtn'); if (gb) gb.hidden = !(c.type === 'dm' && c.peer && !c.peer.is_bot);
    DM.clear(V.headAva).replaceWith(V.headAva = DM.avatar(c.type === 'dm' ? c.peer : { display_name: c.title }, 'sm'));
    const ty = DM.typing[c.id];
    let s;
    if (ty && Date.now() - ty.t < 3500) s = (c.type === 'dm' ? '' : ty.name + ' ') + 'печатает…';
    else if (c.type === 'dm') s = DM.lastSeen(c.peer);
    else s = c.members_count + (c.type === 'channel' ? ' подписчиков' : ' участников');
    V.sub.textContent = s;
    if (DM.onHeader) DM.onHeader(V, c);
  }
  DM.refreshChatHeader = () => { if (V) { const c = DM.chats.find((x) => x.id === V.id); if (c) Object.assign(V.chat, c); renderHeader(); } };

  function renderPinned() {
    if (!V) return;
    const p = V.chat && V.chat.pinned; V.pinned.hidden = !p; DM.clear(V.pinned);
    if (p) {
      V.pinned.appendChild(DM.icon('pin')); V.pinned.firstChild.style.cssText = 'width:18px;height:18px;color:var(--accent);flex:none';
      V.pinned.appendChild(h('div', { class: 'meta' }, h('b', null, 'Закреплено'), h('small', { style: 'color:var(--fg)' }, DM.preview(p))));
      V.pinned.onclick = () => { const el = V.box.querySelector('[data-id="' + p.id + '"]'); if (el) el.scrollIntoView({ block: 'center' }); };
    }
  }

  /* ---------------- messages ---------------- */
  // A finished call is shown as a line in the chat, like in other messengers.
  function callLine(m) {
    const info = DM.callLabel(m);
    const peer = V.chat && V.chat.type === 'dm' ? V.chat.peer : null;
    return h('div', { class: 'callmsg ' + info.cls, 'data-id': m.id },
      DM.icon(info.video ? 'video' : 'phone'), h('span', null, info.text), h('small', null, DM.fmtTime(m.created_at)),
      peer && V.joined ? h('button', { class: 'btn small', type: 'button', onclick: () => DM.startCall(V.chat, info.video) }, 'Позвонить снова') : null);
  }
  function bubble(m) {
    const mine = m.sender.id === DM.me.id, chat = V.chat;
    const el = h('div', { class: 'msg ' + (mine ? 'out' : 'in'), 'data-id': m.id });
    if (!mine && chat.type !== 'dm') el.appendChild(h('div', { class: 'who' }, m.sender.display_name, ' ', DM.rankPill(m.sender), m.sender.is_bot ? h('span', { class: 'botpill' }, 'BOT') : null));
    if (m.kind === 'call') return callLine(m);
    if (m.kind === 'sys') return h('div', { class: 'sysmsg sysline' }, m.text);
    const b = h('div', { class: 'bub' + (m.kind === 'gift' ? ' giftbub' : '') + (m.pending ? ' pending' : '') + (m.failed ? ' failed' : ''), onclick: () => (m.pending ? null : m.failed ? failedMenu(m) : msgMenu(m)) });
    if (m.forward_from) b.appendChild(h('div', { class: 'fwd' }, 'Переслано от ' + m.forward_from));
    if (m.reply) b.appendChild(h('div', { class: 'q' }, h('b', null, m.reply.name), m.reply.deleted ? 'Сообщение удалено' : (m.reply.text || 'Вложение')));
    const stop = (e) => e.stopPropagation();
    if (m.file) {
      const url = '/api/files/' + m.file.id;
      if (m.kind === 'image') b.appendChild(DM.setSrc(h('img', { alt: m.file.name, loading: 'lazy', onclick: async (e) => { e.stopPropagation(); const u = DM.native ? await DM.mediaBlob(url).catch(() => null) : url; if (u) window.open(u, '_blank', 'noopener'); } }), url));
      else if (m.kind === 'video') b.appendChild(DM.setSrc(h('video', { controls: true, preload: 'metadata', playsinline: true, onclick: stop }), url));
      else if (m.kind === 'voice' || m.kind === 'audio') b.appendChild(DM.setSrc(h('audio', { controls: true, preload: 'none', onclick: stop }), url));
      else b.appendChild(h('button', { class: 'filecard', type: 'button', onclick: (e) => { stop(e); DM.downloadFile(m.file); } }, DM.icon('file'), h('div', null, h('div', null, m.file.name), h('small', { style: 'color:var(--muted)' }, DM.size(m.file.size)))));
    }
    if (m.kind === 'gift' && m.gift) b.appendChild(DM.giftCard(m.gift, m));
    if (m.kind === 'poll' && m.poll && DM.pollView) b.appendChild(DM.pollView(m));
    else if (m.text) b.appendChild(h('div', null, m.text));
    const foot = h('div', { class: 'foot' }, m.edited_at ? 'изменено' : null, m.expires_at ? h('span', { class: 'ttl', title: 'Исчезнет' }, '⏱') : null, DM.fmtTime(m.created_at));
    if (mine) {
      // sending → sent → delivered → read
      let tick = '✓', cls = 'ck', tip = 'Отправлено';
      if (m.failed) { tick = '⚠ не отправлено'; cls = 'ck bad'; tip = 'Нажми, чтобы повторить'; }
      else if (m.pending) { tick = '🕓'; cls = 'ck wait'; tip = 'Отправляется'; }
      else if (chat.type === 'dm') {
        if (chat.peer_read && m.id <= chat.peer_read) { tick = '✓✓'; cls = 'ck read'; tip = 'Прочитано'; }
        else if (chat.peer_delivered && m.id <= chat.peer_delivered) { tick = '✓✓'; cls = 'ck'; tip = 'Доставлено'; }
      }
      foot.appendChild(h('span', { class: cls, title: tip, 'aria-label': tip }, tick));
    }
    b.appendChild(foot);
    el.appendChild(b);
    if (m.reactions && m.reactions.length) {
      el.appendChild(h('div', { class: 'rx' }, m.reactions.map((r) => h('button', { type: 'button', class: r.users.includes(DM.me.id) ? 'me' : '', onclick: () => react(m, r.emoji) }, r.emoji + ' ' + r.users.length))));
    }
    return el;
  }

  function renderMsgs(toBottom) {
    if (!V) return;
    const box = V.box, nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    DM.clear(box);
    if (!V.msgs.length) box.appendChild(h('div', { class: 'sysmsg' }, V.joined ? 'Сообщений пока нет. Напиши первым.' : 'Это публичный чат. Присоединись, чтобы читать и писать.'));
    let day = '';
    for (const m of V.msgs.concat(V.pending || [])) {
      const d = DM.fmtDay(m.created_at);
      if (d !== day) { day = d; box.appendChild(h('div', { class: 'daysep' }, d)); }
      box.appendChild(bubble(m));
    }
    if (toBottom || nearBottom) box.scrollTop = box.scrollHeight;
  }

  async function loadOlder() {
    if (!V || !V.msgs.length) return;
    V.loadingMore = true;
    try {
      const r = await DM.get('/chats/' + V.id + '/messages?limit=50&before=' + V.msgs[0].id);
      const prevH = V.box.scrollHeight;
      V.msgs = r.messages.concat(V.msgs); V.hasMore = r.has_more; renderMsgs(false);
      V.box.scrollTop = V.box.scrollHeight - prevH;
    } catch (e) {} finally { if (V) V.loadingMore = false; }
  }

  function addMsg(m) {
    if (!V || m.chat_id !== V.id) return;
    const i = V.msgs.findIndex((x) => x.id === m.id);
    if (i >= 0) V.msgs[i] = m; else V.msgs.push(m);
    V.msgs.sort((a, b) => a.id - b.id);
    renderMsgs(m.sender.id === DM.me.id);
  }
  function markRead() {
    if (!V || !V.msgs.length || document.hidden) return;
    const last = V.msgs[V.msgs.length - 1].id, c = DM.chats.find((x) => x.id === V.id);
    if (c && c.unread) { c.unread = 0; DM.updateBadge(); DM.renderChatList && DM.renderChatList(); }
    DM.post('/chats/' + V.id + '/read', { message_id: last }).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) markRead(); });

  /* ---------------- sending ---------------- */
  function setReply(m) { V.reply = m; V.edit = null; updateBar(); V.ta.focus(); }
  function setEdit(m) { V.edit = m; V.reply = null; V.ta.value = m.text; V.ta.dispatchEvent(new Event('input')); updateBar(); V.ta.focus(); }
  function updateBar() {
    const bar = V.replyBar; DM.clear(bar);
    const m = V.edit || V.reply; bar.hidden = !m; if (!m) return;
    bar.appendChild(h('div', { class: 'meta' }, h('b', null, V.edit ? 'Изменить сообщение' : 'Ответ: ' + m.sender.display_name), h('small', null, DM.preview(m))));
    bar.appendChild(h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Отмена', onclick: () => { V.reply = null; if (V.edit) { V.edit = null; V.ta.value = ''; V.ta.dispatchEvent(new Event('input')); } updateBar(); V.setBtn(); } }, DM.icon('x')));
    V.setBtn();
  }

  let tmpN = 0;
  // The message appears at once with a clock; it becomes a normal message when the server confirms it.
  // If sending fails it stays in the chat marked as not sent, with "retry" and "delete".
  async function sendPending(chatId, tmp) {
    try {
      const r = await DM.post('/chats/' + chatId + '/messages', { text: tmp.text, reply_to: tmp.reply ? tmp.reply.id : undefined });
      if (V && V.id === chatId) V.pending = (V.pending || []).filter((x) => x !== tmp);
      addMsg(r.message);
    } catch (e) {
      tmp.pending = false; tmp.failed = true; tmp.error = DM.errText(e);
      if (!['offline', 'server_error'].includes(e.code) && e.status !== 502 && e.status !== 503) DM.toast(tmp.error);
      if (V && V.id === chatId) renderMsgs(true);
    }
  }
  function failedMenu(m) {
    const sh = DM.sheet('Сообщение не отправлено', h('div', { class: 'stack' }, h('p', { class: 'note' }, m.error || 'Нет связи с сервером'),
      DM.option('Повторить отправку', () => { sh.close(); m.failed = false; m.pending = true; renderMsgs(true); sendPending(V.id, m); }),
      DM.option('Удалить', () => { sh.close(); V.pending = (V.pending || []).filter((x) => x !== m); renderMsgs(false); }, 'danger')));
  }
  async function submit() {
    const text = V.ta.value.trim(); if (!text && !V.edit) return;
    if (V.edit) {
      try { const r = await DM.patch('/messages/' + V.edit.id, { text }); addMsg(r.message); V.edit = null; V.ta.value = ''; V.ta.style.height = 'auto'; updateBar(); V.setBtn(); }
      catch (e) { DM.toast(DM.errText(e)); }
      return;
    }
    const tmp = { id: Number.MAX_SAFE_INTEGER - 1000 + (++tmpN), chat_id: V.id, kind: 'text', text, pending: true, reply: V.reply ? { id: V.reply.id, name: V.reply.sender.display_name, text: V.reply.text } : null, created_at: Date.now(), sender: DM.me };
    (V.pending = V.pending || []).push(tmp);
    V.reply = null; V.ta.value = ''; V.ta.style.height = 'auto'; updateBar(); V.setBtn();
    renderMsgs(true);
    sendPending(V.id, tmp);
  }

  async function sendFile(file, name, kind) {
    try {
      const up = DM.upload ? await DM.upload('/files?name=' + encodeURIComponent(name), file, name) : (DM.toast('Загрузка…'), await DM.api('POST', '/files?name=' + encodeURIComponent(name), undefined, file));
      const caption = kind ? '' : V.ta.value.trim();
      const r = await DM.post('/chats/' + V.id + '/messages', { text: caption, file_id: up.file.id, kind, reply_to: V.reply ? V.reply.id : undefined });
      addMsg(r.message); if (!kind) { V.ta.value = ''; } V.reply = null; updateBar(); V.setBtn();
    } catch (e) { DM.toast(DM.errText(e)); }
  }

  async function toggleRecord() {
    if (!navigator.mediaDevices || !window.MediaRecorder) return DM.toast('Запись голоса работает только по HTTPS');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined), chunks = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const cancelled = V && V.cancelRec; if (V) { V.rec = null; V.cancelRec = false; V.setBtn(); }
        const type = (rec.mimeType || mime || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, { type });
        if (cancelled || blob.size < 800 || !V) return;
        await sendFile(blob, 'voice.' + (type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'), 'voice');
      };
      rec.start(); V.rec = rec; V.setBtn();
    } catch (e) { DM.toast('Нет доступа к микрофону'); }
  }

  /* ---------------- message actions ---------------- */
  async function react(m, emoji) { try { await DM.post('/messages/' + m.id + '/react', { emoji }); } catch (e) { DM.toast(DM.errText(e)); } }

  function msgMenu(m) {
    const c = V.chat, mine = m.sender.id === DM.me.id, admin = c.my_role === 'owner' || c.my_role === 'admin', modr = c.my_role === 'moderator';
    const canWrite = !(c.type === 'channel' && !admin) && !(c.type === 'dm' && c.blocked);
    const sh = DM.sheet(null, h('div', null,
      h('div', { class: 'emojis' }, EMOJI.map((e) => h('button', { type: 'button', onclick: () => { sh.close(); react(m, e); } }, e))),
      canWrite ? DM.option('Ответить', () => { sh.close(); setReply(m); }) : null,
      m.text && m.kind !== 'gift' && !c.secret ? DM.option('Копировать текст', async () => { sh.close(); try { await navigator.clipboard.writeText(m.text); DM.toast('Скопировано'); } catch (e) { DM.toast('Не удалось скопировать'); } }) : null,
      m.kind !== 'gift' && m.kind !== 'poll' && !c.secret ? DM.option('Переслать', () => { sh.close(); forwardTo(m); }) : null,
      !c.secret && !['gift', 'poll', 'sys', 'call'].includes(m.kind) ? DM.option('⭐ В избранное', async () => { sh.close(); try { const r = await DM.post('/saved', { message_id: m.id }); DM.toast(r.already ? 'Уже в избранном' : 'Сохранено в избранное'); } catch (e) { DM.toast(DM.errText(e)); } }) : null,
      m.kind === 'poll' && m.poll && !m.poll.closed && (mine || admin) ? DM.option('Закрыть опрос', () => { sh.close(); DM.confirmSheet('Закрыть опрос? Голосовать больше будет нельзя.', async () => { await DM.post('/polls/' + m.poll.id + '/close'); }); }) : null,
      m.kind === 'gift' && m.gift ? DM.option('Открыть подарок', () => { sh.close(); DM.giftSheet(m.gift.id); }) : null,
      (c.type === 'dm' || admin) ? DM.option(c.pinned && c.pinned.id === m.id ? 'Открепить' : 'Закрепить', async () => {
        sh.close();
        try { await DM.post('/chats/' + V.id + '/pin', { message_id: c.pinned && c.pinned.id === m.id ? null : m.id }); } catch (e) { DM.toast(DM.errText(e)); }
      }) : null,
      mine && m.text !== undefined && m.kind !== 'gift' ? DM.option('Изменить', () => { sh.close(); setEdit(m); }) : null,
      (mine || (c.type !== 'dm' && (admin || modr))) ? DM.option('Удалить', async () => { sh.close(); try { await DM.del('/messages/' + m.id); V.msgs = V.msgs.filter((x) => x.id !== m.id); renderMsgs(false); DM.refreshChats(); } catch (e) { DM.toast(DM.errText(e)); } }, 'bad') : null,
      !mine && m.kind !== 'sys' ? DM.option('🚩 Пожаловаться', () => { sh.close(); DM.reportDialog('message', m.id, 'сообщение'); }, 'bad') : null,
      !mine && c.type !== 'dm' && ['owner', 'admin', 'moderator'].includes(c.my_role) && m.kind !== 'sys' ? DM.option('Модерация автора…', () => { sh.close(); DM.modMenu(c, Object.assign({ role: 'member' }, m.sender), () => {}); }) : null));
  }

  function forwardTo(m) {
    const list = DM.chats.filter((c) => !(c.type === 'channel' && c.my_role === 'member') && !(c.type === 'dm' && c.blocked));
    const comment = h('input', { type: 'text', maxlength: 1000, placeholder: 'Свой комментарий (необязательно)', 'aria-label': 'Комментарий к пересылке', style: 'margin-bottom:8px' });
    const sh = DM.sheet('Переслать в…', list.length ? h('div', null, comment, list.map((c) => h('button', { class: 'row', type: 'button', onclick: async () => {
      try { await DM.post('/messages/' + m.id + '/forward', { chat_id: c.id, comment: comment.value.trim() || undefined }); sh.close(); DM.toast('Переслано: ' + c.title); } catch (e) { DM.toast(DM.errText(e)); }
    } }, DM.avatar(c.type === 'dm' ? c.peer : { display_name: c.title }, 'sm'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, c.title)))))) : h('p', { class: 'note' }, 'Нет чатов, куда можно переслать.'));
  }

  /* ---------------- info sheets ---------------- */
  async function chatInfo() {
    if (!V || !V.chat) return;
    if (V.chat.type === 'dm') return V.chat.peer && (DM.dmInfo ? DM.dmInfo(V.chat) : DM.userCard(V.chat.peer.id));
    try { const d = await DM.get('/chats/' + V.id); V.chat = d.chat; } catch (e) { return DM.toast(DM.errText(e)); }
    const c = V.chat, admin = c.my_role === 'owner' || c.my_role === 'admin', owner = c.my_role === 'owner';
    const content = h('div', { class: 'stack' });
    const draw = () => {
      DM.clear(content);
      const name = h('input', { type: 'text', value: c.title, maxlength: 60, 'aria-label': 'Название', disabled: !admin });
      const desc = h('input', { type: 'text', value: c.description || '', maxlength: 300, placeholder: 'Описание', 'aria-label': 'Описание', disabled: !admin });
      const handle = h('input', { type: 'text', value: c.handle || '', maxlength: 32, placeholder: 'Публичный адрес (необязательно)', 'aria-label': 'Адрес', disabled: !admin });
      const err = h('div', { class: 'err' });
      content.appendChild(h('div', { style: 'display:flex;gap:12px;align-items:center' }, DM.avatar({ display_name: c.title }, 'big'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, c.title)), h('small', null, (c.type === 'channel' ? 'Канал' : 'Группа') + ' · ' + c.members_count))));
      content.appendChild(name); content.appendChild(desc); content.appendChild(handle);
      if (admin) content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: async () => {
        try { await DM.patch('/chats/' + c.id, { title: name.value, description: desc.value, handle: handle.value }); DM.toast('Сохранено'); DM.refreshChats(); const d = await DM.get('/chats/' + c.id); Object.assign(c, d.chat); V.chat = c; renderHeader(); draw(); }
        catch (e) { err.textContent = DM.errText(e); }
      } }, 'Сохранить'));
      content.appendChild(err);
      if (admin) content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => addMember(c, async () => { const d = await DM.get('/chats/' + c.id); Object.assign(c, d.chat); draw(); }) }, 'Добавить участника'));
      DM.chatPrefsBlock(c, content, async () => { const d = await DM.get('/chats/' + c.id); Object.assign(c, d.chat); draw(); });
      DM.chatStaffBlock(c, content, async () => { const d = await DM.get('/chats/' + c.id); Object.assign(c, d.chat); draw(); });
      content.appendChild(h('div', { class: 'sec' }, 'Участники'));
      (c.members || []).forEach((u) => content.appendChild(h('button', { class: 'row', type: 'button', onclick: () => memberMenu(c, u, owner, admin, async () => { const d = await DM.get('/chats/' + c.id); Object.assign(c, d.chat); draw(); }) },
        DM.avatar(u, 'sm'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, u.display_name), DM.rankPill(u)), h('small', null, '@' + u.username)),
        u.role !== 'member' ? h('span', { class: 'pill' }, u.role === 'owner' ? 'владелец' : u.role === 'moderator' ? 'модератор' : 'админ') : null)));
      if (!owner) content.appendChild(h('button', { class: 'btn danger block', type: 'button', onclick: async () => { try { await DM.post('/chats/' + c.id + '/leave'); sh.close(); DM.closeChat(); DM.refreshChats(); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Покинуть'));
      else content.appendChild(h('button', { class: 'btn danger block', type: 'button', onclick: () => confirmSheet('Удалить «' + c.title + '» для всех?', async () => { await DM.del('/chats/' + c.id); sh.close(); DM.closeChat(); DM.refreshChats(); }) }, 'Удалить навсегда'));
    };
    const sh = DM.sheet(c.type === 'channel' ? 'Канал' : 'Группа', content); draw();
  }
  function confirmSheet(text, fn) {
    const sh = DM.sheet(text, h('div', { class: 'stack' }, h('button', { class: 'btn danger block', type: 'button', onclick: async () => { try { await fn(); sh.close(); } catch (e) { DM.toast(DM.errText(e)); } } }, 'Да, подтверждаю'), h('button', { class: 'btn block', type: 'button', onclick: () => sh.close() }, 'Отмена')));
  }
  DM.confirmSheet = confirmSheet;

  function memberMenu(c, u, owner, admin, after) {
    if (u.id === DM.me.id) return DM.userCard(u.id);
    if (['owner', 'admin', 'moderator'].includes(c.my_role)) return DM.modMenu(c, u, after);
    const sh = DM.sheet(u.display_name, h('div', null,
      DM.option('Профиль', () => { sh.close(); DM.userCard(u.id); }),
      owner && u.role !== 'owner' ? DM.option(u.role === 'admin' ? 'Снять админа' : 'Сделать админом', async () => { try { await DM.patch('/chats/' + c.id + '/members/' + u.id, { role: u.role === 'admin' ? 'member' : 'admin' }); sh.close(); after(); } catch (e) { DM.toast(DM.errText(e)); } }) : null,
      admin && u.role !== 'owner' ? DM.option('Удалить из чата', async () => { try { await DM.del('/chats/' + c.id + '/members/' + u.id); sh.close(); after(); } catch (e) { DM.toast(DM.errText(e)); } }, 'bad') : null));
  }

  function userPicker(onPick, filterIds) {
    const inp = h('input', { type: 'search', placeholder: 'Имя или @логин', 'aria-label': 'Поиск пользователей' });
    const out = h('div');
    let t;
    inp.addEventListener('input', () => {
      clearTimeout(t); t = setTimeout(async () => {
        const v = inp.value.trim(); DM.clear(out); if (v.replace(/^@/, '').length < 2) return;
        try {
          const r = await DM.get('/users/search?q=' + encodeURIComponent(v));
          r.users.filter((u) => u.id !== DM.me.id && !(filterIds || []).includes(u.id)).forEach((u) => out.appendChild(h('button', { class: 'row', type: 'button', onclick: () => onPick(u) },
            DM.avatar(u, 'sm'), h('div', { class: 'meta' }, h('b', null, h('span', { class: 't' }, u.display_name), DM.rankPill(u)), h('small', null, '@' + u.username)))));
          if (!out.firstChild) out.appendChild(h('p', { class: 'note' }, 'Никого не найдено.'));
        } catch (e) { out.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
      }, 250);
    });
    return h('div', { class: 'stack' }, inp, out);
  }
  DM.userPicker = userPicker;

  function addMember(c, after) {
    const sh = DM.sheet('Добавить участника', userPicker(async (u) => {
      try { await DM.post('/chats/' + c.id + '/members', { user_id: u.id }); sh.close(); DM.toast('Добавлен: ' + u.display_name); after(); } catch (e) { DM.toast(DM.errText(e)); }
    }, (c.members || []).map((m) => m.id)));
  }

  DM.userCard = async function (userId) {
    let d;
    try { d = await DM.get('/users/' + userId); } catch (e) { return DM.toast(DM.errText(e)); }
    const u = d.user, self = u.id === DM.me.id;
    const content = h('div', { class: 'stack' });
    const draw = () => {
      DM.clear(content);
      content.appendChild(h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center' },
        DM.avatar(u, 'big'), h('b', { style: 'font-size:20px' }, u.display_name, ' ', DM.rankPill(u), u.is_bot ? h('span', { class: 'botpill' }, 'BOT') : null), h('small', { style: 'color:var(--muted)' }, '@' + u.username + ' · ' + DM.lastSeen(u)),
        DM.statusLine(u) || (u.status_text ? h('div', { style: 'color:var(--accent)' }, u.status_text) : null), u.bio ? h('div', { style: 'color:var(--fg);opacity:.85' }, u.bio) : null));
      const ex = h('div', { class: 'stack' }); content.appendChild(ex); DM.userExtras(ex, u);
      if (self) return;
      content.appendChild(h('button', { class: 'btn solid block', type: 'button', onclick: () => { sh.close(); DM.openUserChat(u.id); } }, 'Написать'));
      if (!u.is_bot) content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => { sh.close(); DM.startSecret(u.id); } }, '🔒 Секретный чат'));
      if (!u.is_bot) content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => { sh.close(); DM.giftFlow(u); } }, '🎁 Подарить подарок'));
      const col = h('div'); content.appendChild(col); DM.userCollection(col, u.id);
      const act = async (fn, msg) => { try { await fn(); const nd = await DM.get('/users/' + u.id); d = nd; draw(); if (msg) DM.toast(msg); DM.refreshChats(); } catch (e) { DM.toast(DM.errText(e)); } };
      if (d.contact === 'accepted') content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => act(() => DM.del('/contacts/' + u.id), 'Удалён из контактов') }, 'Удалить из контактов'));
      else if (d.contact === 'pending') content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => act(() => DM.del('/contacts/' + u.id), 'Заявка отменена') }, 'Отменить заявку'));
      else content.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => act(() => DM.post('/contacts/request', { user_id: u.id }), d.contact === 'incoming' ? 'Теперь вы друзья' : 'Заявка отправлена') }, d.contact === 'incoming' ? 'Принять заявку' : 'Добавить в друзья'));
      content.appendChild(h('button', { class: 'btn danger block', type: 'button', onclick: () => act(() => d.blocked ? DM.del('/blocks/' + u.id) : DM.post('/blocks/' + u.id), d.blocked ? 'Разблокирован' : 'Заблокирован') }, d.blocked ? 'Разблокировать' : 'Заблокировать'));
      content.appendChild(h('button', { class: 'btn danger block', type: 'button', onclick: () => { sh.close(); DM.reportDialog('user', u.id, '@' + u.username); } }, '🚩 Пожаловаться'));
    };
    const sh = DM.sheet(null, content); draw();
  };

  /* ---------------- realtime ---------------- */
  const W = DM.wsHandlers;
  W.message = (d) => {
    const m = d.message, mine = m.sender.id === DM.me.id;
    if (!mine) { delete DM.typing[m.chat_id]; lastMsgAt[m.chat_id] = Date.now(); }   // a sent message ends "typing…"
    const c = DM.chats.find((x) => x.id === m.chat_id);
    const viewing = V && V.id === m.chat_id && !document.hidden;
    if (!c) DM.refreshChats();
    else { c.last = m; if (mine && c.peer_delivered != null) { /* own message echoed from another device */ } if (!mine && !viewing) c.unread = (c.unread || 0) + 1; DM.sortChats(); DM.updateBadge(); DM.renderChatList && DM.renderChatList(); }
    if (V && V.id === m.chat_id) { addMsg(m); if (!mine) markRead(); }
    if (!mine && !viewing && !(DM.chatQuiet && DM.chatQuiet(m))) DM.notify(m.sender.display_name + (c && c.type !== 'dm' ? ' · ' + c.title : ''), DM.preview(m).replace(/^Вы: /, ''), 'chat' + m.chat_id);
  };
  W.message_edit = (d) => {
    const m = d.message, c = DM.chats.find((x) => x.id === m.chat_id);
    if (c && c.last && c.last.id === m.id) { c.last = m; DM.renderChatList && DM.renderChatList(); }
    if (V && V.id === m.chat_id) addMsg(m);
  };
  W.message_delete = (d) => {
    if (V && V.id === d.chat_id) { V.msgs = V.msgs.filter((x) => x.id !== d.id); renderMsgs(false); }
    DM.refreshChats();
  };
  W.delivered = (d) => {
    const c = DM.chats.find((x) => x.id === d.chat_id);
    if (c && c.type === 'dm') { c.peer_delivered = Math.max(c.peer_delivered || 0, d.message_id); if (V && V.id === c.id) { V.chat.peer_delivered = c.peer_delivered; renderMsgs(false); } }
  };
  W.read = (d) => {
    const c = DM.chats.find((x) => x.id === d.chat_id);
    if (c && c.type === 'dm') { c.peer_read = d.message_id; c.peer_delivered = Math.max(c.peer_delivered || 0, d.message_id); if (V && V.id === c.id) { V.chat.peer_read = d.message_id; V.chat.peer_delivered = c.peer_delivered; renderMsgs(false); } }
  };
  const lastMsgAt = {};
  W.typing = (d) => {
    if (Date.now() - (lastMsgAt[d.chat_id] || 0) < 2000) return;   // a late "typing" event that overtook its own message
    DM.typing[d.chat_id] = { name: d.name, t: Date.now() };
    setTimeout(() => { DM.renderChatList && DM.renderChatList(); }, 3700);
    if (V && V.id === d.chat_id) { renderHeader(); setTimeout(() => { if (V && V.id === d.chat_id) renderHeader(); }, 3600); }
  };
  W.chat_update = async (d) => {
    await DM.refreshChats();
    if (V && V.id === d.chat_id) {
      try { const r = await DM.get('/chats/' + d.chat_id); V.chat = r.chat; renderHeader(); renderPinned(); renderComposerState(); } catch (e) {}
    }
  };
  W.chat_removed = (d) => {
    DM.chats = DM.chats.filter((c) => c.id !== d.chat_id); DM.renderChatList && DM.renderChatList(); DM.updateBadge();
    if (V && V.id === d.chat_id) { DM.toast('Чат больше недоступен'); DM.closeChat(); }
  };
  W.presence = (d) => {
    for (const c of DM.chats) if (c.peer && c.peer.id === d.user.id) c.peer = d.user;
    DM.renderChatList && DM.renderChatList(); DM.refreshChatHeader(); DM.onPresence && DM.onPresence(d.user);
  };
  W.open = () => { DM.refreshChats(); if (V) { /* reload latest messages after reconnect */ DM.get('/chats/' + V.id + '/messages?limit=50').then((r) => { if (V) { V.msgs = r.messages; renderMsgs(false); } }).catch(() => {}); } };
})();
