'use strict';
// Voice and video calls (WebRTC). The server relays only the signalling; media goes device to device.
(function () {
  const DM = window.DM, h = DM.h;
  const W = DM.wsHandlers;
  let call = null;               // the one call this device takes part in
  let ring = null;               // ringtone handle

  DM.callsSupported = () => !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const p2 = (n) => ('0' + n).slice(-2);
  const clock = (s) => (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + p2(Math.floor(s / 60) % 60) + ':' + p2(s % 60);

  // Text of a call line in the chat: the server stores "reason|seconds|video".
  DM.callLabel = function (m) {
    const [reason, dur, vid] = String(m.text || '').split('|');
    const video = vid === '1', mine = DM.me && m.sender.id === DM.me.id, name = video ? 'Видеозвонок' : 'Звонок';
    const d = Number(dur) || 0;
    const t = {
      completed: [name + ' ' + clock(d), 'ok'],
      missed: [mine ? 'Нет ответа' : 'Пропущенный ' + name.toLowerCase(), 'bad'],
      declined: [mine ? name + ' отклонён' : 'Ты отклонил ' + name.toLowerCase(), 'bad'],
      cancelled: [mine ? 'Отменённый ' + name.toLowerCase() : 'Пропущенный ' + name.toLowerCase(), 'bad'],
      busy: [mine ? 'Занято' : 'Пропущенный ' + name.toLowerCase() + ' (ты был в звонке)', 'bad'],
      offline: [mine ? 'Не в сети' : 'Пропущенный ' + name.toLowerCase() + ' (ты был не в сети)', 'bad'],
      failed: [name + ' прервался', 'bad']
    }[reason] || [name, ''];
    return { text: t[0], cls: t[1], video };
  };

  /* ---------------- ringtone: made with WebAudio, no sound files ---------------- */
  function startRing() {
    stopRing();
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return;
      const ac = new Ctx(); let on = true;
      const beep = () => {
        if (!on) return;
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = 'sine'; o.frequency.value = 520; g.gain.value = 0.0001; o.connect(g); g.connect(ac.destination);
        const t = ac.currentTime; g.gain.exponentialRampToValueAtTime(0.12, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7); o.start(t); o.stop(t + 0.75);
        try { if (navigator.vibrate) navigator.vibrate([300, 200, 300]); } catch (e) {}
      };
      beep(); const iv = setInterval(beep, 1800);
      ring = { stop() { on = false; clearInterval(iv); try { ac.close(); } catch (e) {} } };
    } catch (e) { ring = null; }
  }
  function stopRing() { if (ring) { ring.stop(); ring = null; } }

  /* ---------------- UI ---------------- */
  function ui() {
    const c = call; if (!c) return;
    if (!c.el) {
      c.status = h('div', { class: 'cstat' }); c.sub = h('div', { class: 'csub' });
      c.remoteV = h('video', { class: 'cremote', autoplay: true, playsinline: true });
      c.localV = h('video', { class: 'clocal', autoplay: true, muted: true, playsinline: true });
      c.audioEl = h('audio', { autoplay: true });
      c.btns = h('div', { class: 'cbtns' });
      c.el = h('div', { class: 'callv', role: 'dialog', 'aria-label': 'Звонок' },
        c.remoteV, c.localV, c.audioEl,
        h('div', { class: 'cmid' }, DM.avatar(c.peer, 'big'), h('h2', null, c.peer.display_name), c.status, c.sub), c.btns);
      document.body.appendChild(c.el);
    }
    const act = c.state === 'active';
    c.el.classList.toggle('vid', !!(c.video && act));
    c.el.classList.toggle('ringing', c.state === 'ringing' || c.state === 'incoming');
    c.status.textContent = { calling: 'Соединяю…', ringing: 'Звоним…', incoming: c.video ? 'Входящий видеозвонок' : 'Входящий звонок', connecting: 'Подключение…', active: clock(c.secs || 0) }[c.state] || '';
    c.sub.textContent = c.note || '';
    DM.clear(c.btns);
    const btn = (cls, icon, label, fn, on, short) => h('button', { class: 'cbtn ' + cls + (on ? ' on' : ''), type: 'button', 'aria-label': label, 'aria-pressed': on === undefined ? null : String(!!on), onclick: fn }, DM.icon(icon), h('small', null, short || label));
    if (c.state === 'incoming') {
      c.btns.appendChild(btn('red', 'hang', 'Отклонить', () => { DM.wsSend({ t: 'call', op: 'decline', call_id: c.id }); }));
      c.btns.appendChild(btn('green', c.video ? 'video' : 'phone', 'Принять', () => accept()));
    } else {
      if (act || c.state === 'connecting') {
        c.btns.appendChild(btn('', 'mute', c.muted ? 'Включить микрофон' : 'Выключить микрофон', () => { setMuted(!c.muted); }, c.muted, 'Микрофон'));
        if (c.video) c.btns.appendChild(btn('', 'camoff', c.camOff ? 'Включить камеру' : 'Выключить камеру', () => { setCam(!c.camOff); }, c.camOff, 'Камера'));
      }
      c.btns.appendChild(btn('red', 'hang', c.state === 'active' || c.state === 'connecting' ? 'Завершить' : 'Отменить', () => hangup()));
    }
  }
  function setMuted(v) { if (!call) return; call.muted = v; (call.local ? call.local.getAudioTracks() : []).forEach((t) => { t.enabled = !v; }); ui(); }
  function setCam(off) { if (!call) return; call.camOff = off; (call.local ? call.local.getVideoTracks() : []).forEach((t) => { t.enabled = !off; }); ui(); }

  /* ---------------- media and peer connection ---------------- */
  async function getMedia(video) {
    try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: video ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } : false }); }
    catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      DM.toast(denied ? 'Нет доступа к ' + (video ? 'камере или микрофону' : 'микрофону') + '. Разреши его в настройках.' : (e && e.name === 'NotFoundError' ? 'Микрофон или камера не найдены' : 'Не удалось включить микрофон'));
      return null;
    }
  }
  async function makePc() {
    let ice = [{ urls: 'stun:stun.l.google.com:19302' }];
    try { ice = (await DM.get('/calls/ice')).iceServers || ice; } catch (e) { /* the default STUN is used */ }
    const pc = new RTCPeerConnection({ iceServers: ice });
    call.pc = pc; call.pendingIce = [];
    call.local.getTracks().forEach((t) => pc.addTrack(t, call.local));
    pc.onicecandidate = (e) => { if (e.candidate && call) DM.wsSend({ t: 'call', op: 'signal', call_id: call.id, data: { candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate } }); };
    pc.ontrack = (e) => {
      const stream = e.streams[0] || new MediaStream([e.track]);
      if (call) { call.remote = stream; if (call.video) call.remoteV.srcObject = stream; call.audioEl.srcObject = stream; const p = call.audioEl.play(); if (p && p.catch) p.catch(() => {}); }
    };
    pc.onconnectionstatechange = () => {
      if (!call || call.pc !== pc) return;
      const s = pc.connectionState;
      if (s === 'connected') { clearTimeout(call.dropT); markActive(); }
      else if (s === 'disconnected') { call.note = 'Связь нестабильна…'; ui(); call.dropT = setTimeout(() => { if (call && call.pc === pc && pc.connectionState !== 'connected') hangup('Связь потеряна'); }, 10000); }
      else if (s === 'failed') hangup('Не удалось соединиться. Возможно, нужен TURN-сервер (см. README).');
    };
    if (call.video) call.localV.srcObject = call.local;
    return pc;
  }
  function markActive() {
    if (!call || call.state === 'active') return;
    call.state = 'active'; call.note = ''; call.secs = 0; call.t0 = Date.now();
    call.tick = setInterval(() => { if (call) { call.secs = Math.round((Date.now() - call.t0) / 1000); call.status.textContent = clock(call.secs); } }, 1000);
    stopRing(); ui();
  }
  async function flushIce() { if (!call || !call.pc || !call.pc.remoteDescription) return; for (const c of call.pendingIce.splice(0)) { try { await call.pc.addIceCandidate(c); } catch (e) { /* a late candidate */ } } }

  function cleanup(msg) {
    stopRing();
    const c = call; call = null;
    if (!c) return;
    clearInterval(c.tick); clearTimeout(c.dropT);
    try { c.pc && c.pc.close(); } catch (e) {}
    try { c.local && c.local.getTracks().forEach((t) => t.stop()); } catch (e) {}
    if (c.el) c.el.remove();
    if (msg) DM.toast(msg);
  }

  /* ---------------- actions ---------------- */
  DM.startCall = async function (chat, video) {
    if (!DM.callsSupported()) return DM.toast('Этот браузер не поддерживает звонки');
    if (call) return DM.toast('Ты уже в звонке');
    if (!DM.wsOpen()) return DM.toast('Нет соединения с сервером');
    if (!chat || chat.type !== 'dm' || !chat.peer) return;
    call = { id: null, chatId: chat.id, peer: chat.peer, video: !!video, dir: 'out', state: 'calling', muted: false, camOff: false };
    ui();
    const local = await getMedia(video);
    if (!call) { if (local) local.getTracks().forEach((t) => t.stop()); return; }
    if (!local) return cleanup();
    call.local = local;
    DM.wsSend({ t: 'call', op: 'invite', chat_id: chat.id, video: !!video });
    call.inviteT = setTimeout(() => { if (call && !call.id) cleanup('Сервер не ответил на звонок'); }, 8000);
  };

  async function accept() {
    const c = call; if (!c || c.state !== 'incoming') return;
    stopRing();
    const local = await getMedia(c.video);
    if (!call || call !== c) { if (local) local.getTracks().forEach((t) => t.stop()); return; }
    if (!local) { DM.wsSend({ t: 'call', op: 'decline', call_id: c.id }); return; }    // without a microphone the call can not be answered
    c.local = local; c.state = 'connecting'; ui();
    await makePc();
    DM.wsSend({ t: 'call', op: 'accept', call_id: c.id });
  }
  function hangup(msg) {
    if (!call) return;
    if (call.id) DM.wsSend({ t: 'call', op: 'end', call_id: call.id });
    cleanup(msg);
  }

  /* ---------------- messages from the server ---------------- */
  W.call = async (d) => {
    switch (d.op) {
      case 'incoming': {
        if (call) return;                                       // the server already answers "busy" to callers in this case
        const chat = DM.chats.find((x) => x.id === d.chat_id);
        call = { id: d.call_id, chatId: d.chat_id, peer: d.from, video: !!d.video, dir: 'in', state: 'incoming', muted: false, camOff: false };
        ui(); startRing();
        DM.notify(d.from.display_name, d.video ? 'Входящий видеозвонок' : 'Входящий звонок', 'call');
        if (!chat) DM.refreshChats();
        break;
      }
      case 'ringing':
        if (call && call.dir === 'out') { clearTimeout(call.inviteT); call.id = d.call_id; call.state = 'ringing'; ui(); }
        break;
      case 'accepted': {
        if (!call || call.id !== d.call_id || call.dir !== 'out') return;
        call.state = 'connecting'; ui();
        const pc = await makePc();
        try {
          const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
          DM.wsSend({ t: 'call', op: 'signal', call_id: call.id, data: { sdp: { type: offer.type, sdp: offer.sdp } } });
        } catch (e) { hangup('Не удалось начать соединение'); }
        break;
      }
      case 'signal': {
        if (!call || call.id !== d.call_id || !call.pc) return;
        const pc = call.pc;
        try {
          if (d.data.sdp) {
            await pc.setRemoteDescription(d.data.sdp);
            if (d.data.sdp.type === 'offer') { const ans = await pc.createAnswer(); await pc.setLocalDescription(ans); DM.wsSend({ t: 'call', op: 'signal', call_id: call.id, data: { sdp: { type: ans.type, sdp: ans.sdp } } }); }
            await flushIce();
          } else if (d.data.candidate !== undefined) {
            if (pc.remoteDescription) await pc.addIceCandidate(d.data.candidate); else call.pendingIce.push(d.data.candidate);
          }
        } catch (e) { /* a broken or late signal; a failed connection is detected by the state change */ }
        break;
      }
      case 'taken':
        if (call && call.id === d.call_id && call.state === 'incoming') cleanup('Ответили на другом устройстве');
        break;
      case 'ended': {
        if (!call || call.id !== d.call_id) return;
        const why = { declined: 'Звонок отклонён', cancelled: '', missed: 'Нет ответа', busy: 'Абонент занят', offline: 'Абонент не в сети', failed: 'Звонок прервался', completed: 'Звонок завершён' }[d.reason];
        cleanup(call.dir === 'in' && ['cancelled', 'missed'].includes(d.reason) ? 'Пропущенный звонок' : why);
        break;
      }
      case 'error': {
        if (call && !call.id) cleanup(CALLERR[d.code] || 'Не удалось позвонить');
        else if (d.code === 'no_such_call' && call && call.id === d.call_id) cleanup('Звонок уже завершён');
        else if (d.code === 'rate_limited') DM.toast('Слишком много звонков. Подожди минуту.');
        break;
      }
    }
  };
  // The server ended the call when this device's socket dropped. After reconnecting, drop the local call too.
  const prevOpen = W.open;
  W.open = () => { if (call && call.id) cleanup('Связь с сервером прервалась, звонок завершён'); if (prevOpen) prevOpen(); };
  window.addEventListener('beforeunload', () => { if (call && call.id) { try { DM.wsSend({ t: 'call', op: 'end', call_id: call.id }); } catch (e) {} } });
  const CALLERR = { blocked: 'Звонок невозможен: один из вас заблокирован', contacts_only: 'Этот человек принимает звонки только от контактов', not_member: 'Звонок недоступен', already_in_call: 'Ты уже в звонке', bad_request: 'Ошибка запроса', rate_limited: 'Слишком много звонков. Подожди минуту.' };
})();
