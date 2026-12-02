'use strict';
// One-to-one voice and video calls. The server only does signalling (who calls whom, ringing, accept, end)
// and relays WebRTC offers/answers/ICE candidates between the two devices. Audio and video travel
// directly between the devices (peer to peer) or through a TURN relay, never through this server.
const crypto = require('crypto');

module.exports = function calls(ctx) {
  const { db, router, fail, limited, getUser, sendTo, isOnline, isBlocked, isContact, createMessage, userPub, now, envNum } = ctx;
  const sockets = ctx.sockets;

  const RING_MS = () => envNum('CALL_RING_MS', 45000);
  const active = new Map();      // call id -> call
  const busy = new Map();        // user id -> call id

  /* ------------------------------------------------------------ ICE servers */
  // STUN finds the public address. TURN relays media when a direct path is impossible (mobile networks, strict NAT).
  // Without TURN some pairs of networks cannot connect. TURN is configured with environment variables only:
  //   TURN_URLS=turn:host:3478,turns:host:5349   plus either TURN_SECRET (coturn "use-auth-secret", short-lived logins)
  //   or TURN_USERNAME and TURN_CREDENTIAL (static login from a TURN provider).
  function iceServers(userId) {
    const out = [{ urls: (process.env.STUN_URLS || 'stun:stun.l.google.com:19302').split(',').map((s) => s.trim()).filter(Boolean) }];
    const urls = (process.env.TURN_URLS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (urls.length) {
      if (process.env.TURN_SECRET) {
        const username = Math.floor(Date.now() / 1000 + 3600) + ':' + userId;
        out.push({ urls, username, credential: crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64') });
      } else if (process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
        out.push({ urls, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
      }
    }
    return out;
  }
  router.get('/calls/ice', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ iceServers: iceServers(req.user.id), relay: !!(process.env.TURN_URLS && (process.env.TURN_SECRET || process.env.TURN_USERNAME)) });
  });

  /* ------------------------------------------------------------ helpers */
  const socketsOf = (userId) => [...(sockets.get(userId) || [])].filter((w) => w.readyState === 1);
  const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(Object.assign({ t: 'call' }, o))); };
  const sendUser = (userId, o) => { for (const w of socketsOf(userId)) send(w, o); };
  const err = (ws, code, extra) => send(ws, Object.assign({ op: 'error', code }, extra || {}));

  async function finish(call, reason) {
    if (call.state === 'ended') return;
    clearTimeout(call.timer);
    const wasActive = call.state === 'active';
    call.state = 'ended';
    active.delete(call.id);
    if (busy.get(call.caller) === call.id) busy.delete(call.caller);
    if (busy.get(call.callee) === call.id) busy.delete(call.callee);
    const t = now();
    const duration = wasActive ? Math.max(0, Math.round((t - call.answeredAt) / 1000)) : 0;
    const msg = { op: 'ended', call_id: call.id, reason, duration };
    sendUser(call.caller, msg); sendUser(call.callee, msg);
    try {
      await db.run("UPDATE calls SET state='ended', end_reason=?, ended_at=? WHERE id=?", [reason, t, call.id]);
      // a line in the chat, so both people see a call history (and the callee sees what they missed)
      const chat = await db.get('SELECT * FROM chats WHERE id=?', [call.chatId]);
      const caller = await getUser(call.caller);
      if (chat && caller) await createMessage(chat, caller, { text: reason + '|' + duration + '|' + (call.video ? 1 : 0), sys_kind: 'call' });
    } catch (e) { console.error('[calls] finish error:', e.message); }
  }

  // Everything a client is allowed to send. Every message is checked against the stored call and the sender.
  async function onMessage(ws, userId, d) {
    const op = String(d.op || '');
    if (op === 'invite') return await invite(ws, userId, d);
    const call = active.get(Number(d.call_id));
    if (!call || call.state === 'ended') return err(ws, 'no_such_call', { call_id: d.call_id });
    const isCaller = call.caller === userId, isCallee = call.callee === userId;
    if (!isCaller && !isCallee) return err(ws, 'no_such_call', { call_id: d.call_id });   // strangers learn nothing

    if (op === 'accept') {
      if (!isCallee || call.state !== 'ringing') return err(ws, 'bad_state');
      call.state = 'active'; call.answeredAt = now(); call.calleeWs = ws;
      clearTimeout(call.timer);
      await db.run("UPDATE calls SET state='active', answered_at=? WHERE id=?", [call.answeredAt, call.id]);
      for (const w of socketsOf(call.callee)) if (w !== ws) send(w, { op: 'taken', call_id: call.id });   // other devices stop ringing
      send(call.callerWs, { op: 'accepted', call_id: call.id });
      return;
    }
    if (op === 'decline') { if (!isCallee || call.state !== 'ringing') return err(ws, 'bad_state'); return await finish(call, 'declined'); }
    if (op === 'cancel') { if (!isCaller || call.state !== 'ringing') return err(ws, 'bad_state'); return await finish(call, 'cancelled'); }
    if (op === 'end') {
      if (call.state === 'ringing') return await finish(call, isCaller ? 'cancelled' : 'declined');
      return await finish(call, 'completed');
    }
    if (op === 'signal') {
      if (call.state !== 'active') return err(ws, 'bad_state');
      if (limited('sig:' + call.id, 600, 60000)) return;
      const peer = isCaller ? call.calleeWs : call.callerWs;
      // the sender must be the socket that took part in the call, otherwise a second tab could inject signals
      if (ws !== (isCaller ? call.callerWs : call.calleeWs)) return err(ws, 'bad_state');
      const data = d.data;
      if (!data || typeof data !== 'object' || JSON.stringify(data).length > 12000) return;
      const out = {};
      if (data.sdp && typeof data.sdp === 'object' && ['offer', 'answer'].includes(data.sdp.type) && typeof data.sdp.sdp === 'string') out.sdp = { type: data.sdp.type, sdp: data.sdp.sdp };
      else if (data.candidate !== undefined && (data.candidate === null || typeof data.candidate === 'object')) out.candidate = data.candidate;
      else return;
      send(peer, { op: 'signal', call_id: call.id, data: out });
      return;
    }
  }

  async function invite(ws, userId, d) {
    if (limited('callinv:' + userId, 12, 60000)) return err(ws, 'rate_limited');
    const chatId = Number(d.chat_id);
    if (!Number.isInteger(chatId) || chatId < 1) return err(ws, 'bad_request');
    const chat = await db.get("SELECT * FROM chats WHERE id=? AND type='dm'", [chatId]);
    const me = await getUser(userId);
    const other = chat && await db.get('SELECT user_id FROM members WHERE chat_id=? AND user_id!=?', [chatId, userId]);
    const mine = chat && await db.get('SELECT 1 FROM members WHERE chat_id=? AND user_id=?', [chatId, userId]);
    if (!chat || !other || !mine) return err(ws, 'not_member');
    const callee = await getUser(other.user_id);
    if (!callee || callee.banned || callee.is_bot || !me || me.banned) return err(ws, 'not_found');
    if (await isBlocked(callee.id, userId) || await isBlocked(userId, callee.id)) return err(ws, 'blocked');
    if (callee.priv_who_can_message === 'contacts' && !await isContact(callee.id, userId)) return err(ws, 'contacts_only');
    if (busy.has(userId)) return err(ws, 'already_in_call');

    const t = now(), video = !!d.video;
    const row = await db.get('INSERT INTO calls(chat_id,caller_id,callee_id,video,created_at) VALUES(?,?,?,?,?) RETURNING id', [chatId, userId, callee.id, video, t]);
    const call = { id: row.id, chatId, caller: userId, callee: callee.id, video, state: 'ringing', callerWs: ws, calleeWs: null, createdAt: t, timer: null };
    if (busy.has(callee.id)) { active.set(call.id, call); busy.set(userId, call.id); send(ws, { op: 'ringing', call_id: call.id, chat_id: chatId, video }); return await finish(call, 'busy'); }
    if (!isOnline(callee.id)) { if (ctx.hooks.push) ctx.hooks.push(callee.id, { title: me.display_name, body: video ? 'Пропущенный видеозвонок' : 'Пропущенный звонок', tag: 'call' + chatId, data: { type: 'call', chat_id: chatId } }); active.set(call.id, call); busy.set(userId, call.id); send(ws, { op: 'ringing', call_id: call.id, chat_id: chatId, video }); return await finish(call, 'offline'); }
    active.set(call.id, call); busy.set(userId, call.id); busy.set(callee.id, call.id);
    call.timer = setTimeout(() => { finish(call, 'missed').catch(() => {}); }, RING_MS());
    call.timer.unref();
    send(ws, { op: 'ringing', call_id: call.id, chat_id: chatId, video });
    const from = await userPub(me, callee.id);
    sendUser(callee.id, { op: 'incoming', call_id: call.id, chat_id: chatId, video, from });
  }

  // A device that disconnects takes part in the call no longer.
  async function onSocketClosed(userId, ws) {
    for (const call of [...active.values()]) {
      if (call.state === 'ended') continue;
      if (call.state === 'active' && (call.callerWs === ws || call.calleeWs === ws)) await finish(call, 'failed');
      else if (call.state === 'ringing' && call.callerWs === ws) await finish(call, 'cancelled');
      else if (call.state === 'ringing' && call.callee === userId && !socketsOf(userId).filter((w) => w !== ws).length) await finish(call, 'missed');
    }
  }

  return { onMessage, onSocketClosed, active, busy };
};
