'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { db, migrate, close: closeDb } = require('./db');
const P = require('./perms');
const G = require('./progress');

const APP_VERSION = require('./package.json').version;
const PORT = process.env.PORT || 3000;
const now = () => Date.now();
const DAY = 86400000;
// Every limit comes from an environment variable. They are read when used, so tests can change them.
const envNum = (name, def) => { const raw = process.env[name]; const v = Number(raw); return raw !== undefined && raw !== '' && Number.isFinite(v) ? v : def; };
const ACCESS_TTL = () => envNum('ACCESS_TOKEN_TTL_MS', 15 * 60000);   // access token: 15 minutes
const REFRESH_TTL = () => envNum('REFRESH_TOKEN_TTL_MS', 60 * DAY);    // refresh token: 60 days, renewed on every refresh
const SESSION_MAX = () => envNum('SESSION_MAX_MS', 180 * DAY);         // a device has to sign in again after 180 days
const REFRESH_GRACE = () => envNum('REFRESH_GRACE_MS', 20000);         // parallel refresh requests inside this window are a race, not theft
const WELCOME_COINS = 10;                                              // DARK coins for a new account
const MAX_FILE_MB = 20;                                                // hard upper limit; the admin setting max_file_mb can only lower it
const CORS_ORIGINS = () => (process.env.CORS_ORIGINS || 'https://localhost,capacitor://localhost,http://localhost').split(',').map((s) => s.trim()).filter(Boolean);
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);   // ids from clients are validated before they reach SQL

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY || process.env.RENDER) app.set('trust proxy', 1);   // Render sets RENDER=true

/* ------------------------------------------------------------------ helpers */
const getUser = async (id) => { const n = toId(id); return n ? await db.get('SELECT * FROM users WHERE id=?', [n]) : undefined; };
const getSetting = async (k) => (await db.get('SELECT value FROM settings WHERE key=?', [k]) || {}).value;
const setSetting = async (k, v) => await db.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [k, String(v)]);
const ownerExists = async () => !!await db.get("SELECT 1 FROM users WHERE rank='OWNER'");

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function setCookie(req, res, name, val, maxAgeSec, cookiePath = '/') {
  const secure = process.env.SECURE_COOKIES === '1' || req.secure;
  const c = `${name}=${encodeURIComponent(val)}; HttpOnly; SameSite=Strict; Path=${cookiePath}; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}${secure ? '; Secure' : ''}`;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}
function clearCookie(req, res, name, cookiePath = '/') { setCookie(req, res, name, '', 0, cookiePath); }

async function audit(req, action, o = {}) {
  const actor = req && (req.support || req.user);
  await db.run('INSERT INTO audit_logs(actor_id,actor_name,action,target_user_id,target,details,ip,created_at) VALUES(?,?,?,?,?,?,?,?)', [actor ? actor.id : null, actor ? actor.username : '', action, o.target_user_id || null, o.target || '', o.details || '', (req && req.ip) || '', now()]);
}
function fail(res, code, error, extra) { return res.status(code).json(Object.assign({ error }, extra || {})); }

// simple in-memory rate limiter
const buckets = new Map();
function limited(key, max, windowMs) {
  const t = now();
  const arr = (buckets.get(key) || []).filter(x => t - x < windowMs);
  if (arr.length >= max) { buckets.set(key, arr); return true; }
  arr.push(t); buckets.set(key, arr); return false;
}
setInterval(() => { const t = now(); for (const [k, v] of buckets) if (!v.some(x => t - x < 3600000)) buckets.delete(k); }, 600000).unref();

/* --------------------------------------------------------------- user shape */
const sockets = new Map(); // userId -> Set<ws>
const hooks = { sweepers: [] };   // filled in by economy.js / calls.js / secret.js / bots.js
const isOnline = (id) => sockets.has(id) && sockets.get(id).size > 0;

async function isContact(a, b) { return !!await db.get("SELECT 1 FROM contacts WHERE user_id=? AND contact_id=? AND status='accepted'", [a, b]); }
async function isBlocked(by, who) { return !!await db.get('SELECT 1 FROM blocks WHERE user_id=? AND blocked_id=?', [by, who]); }

async function userPub(u, viewerId) {
  if (!u) return null;
  let visible = u.priv_last_seen === 'all' || viewerId === u.id || (u.priv_last_seen === 'contacts' && await isContact(u.id, viewerId));
  // a status expires on its own; its photo is shown to friends and to its owner only
  const stAlive = !u.status_until || u.status_until > now();
  const stPhoto = !!u.status_file && stAlive && (viewerId === u.id || await isContact(u.id, viewerId));
  return {
    id: u.id, username: u.username, display_name: u.display_name, bio: u.bio, status_text: stAlive ? u.status_text : '',
    status: stAlive ? { text: u.status_text, emoji: u.status_emoji, color: u.status_color, has_photo: stPhoto, until: u.status_until } : { text: '', emoji: '', color: '', has_photo: false, until: null },
    dark_id: u.dark_id, level: G.levelOf(u.xp), is_bot: !!u.is_bot,
    has_avatar: !!u.avatar_file, rank: u.rank, rank_label: P.RANK_LABELS[u.rank] || u.rank,
    online: visible ? isOnline(u.id) : false,
    last_seen: visible ? u.last_seen : null, last_seen_hidden: !visible,
    banned: !!u.banned
  };
}
async function userSelf(u) {
  return Object.assign(await userPub(u, u.id), {
    perms: P.permsOf(u),
    privacy: { last_seen: u.priv_last_seen, read_receipts: !!u.priv_read_receipts, who_can_message: u.priv_who_can_message },
    notif_enabled: !!u.notif_enabled, accent: u.accent, theme: u.theme,
    progress: G.levelInfo(u.xp), streak: hooks.streakOut ? hooks.streakOut(u) : null
  });
}

/* ------------------------------------------------------------------ sessions */
// A session is one signed-in device. It has a short-lived access token and a long-lived, single-use
// refresh token that is replaced on every refresh. Only SHA-256 hashes of the tokens are stored.
const newTokens = () => ({ access: P.randomToken(32), refresh: P.randomToken(32) });
const isNative = (req) => req.headers['x-dm-client'] === 'native';

async function createSession(req, user, opts = {}) {
  const t = now(), tok = newTokens(), support = !!opts.support_by;
  const accessExpiresAt = t + (support ? opts.ttl : ACCESS_TTL());
  const expiresAt = t + (support ? opts.ttl : Math.min(REFRESH_TTL(), SESSION_MAX()));
  const device = String(opts.device || req.headers['user-agent'] || '').slice(0, 120);
  const row = await db.get('INSERT INTO sessions(user_id,device,ip,created_at,last_used,expires_at,support_by,access_hash,access_expires_at,refresh_hash) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id',
    [user.id, device, req.ip || '', t, t, expiresAt, opts.support_by || null, P.sha256(tok.access), accessExpiresAt, P.sha256(tok.refresh)]);
  return { id: row.id, access: tok.access, refresh: support ? null : tok.refresh, accessExpiresAt, expiresAt };
}
// Valid means: not revoked, the refresh window is still open and the access token has not expired.
async function findSession(token) {
  if (!token) return null;
  const s = await db.get('SELECT * FROM sessions WHERE access_hash=?', [P.sha256(String(token))]);
  const t = now();
  if (!s || s.revoked || s.expires_at < t || s.access_expires_at < t) return null;
  return s;
}
// The Android app gets the tokens in the JSON body and keeps them in its own storage.
// Browsers get HttpOnly cookies and their JavaScript never sees a token.
function attachSession(req, res, sess) {
  if (isNative(req)) return { tokens: { access_token: sess.access, refresh_token: sess.refresh, access_expires_at: sess.accessExpiresAt, access_expires_in: Math.max(0, sess.accessExpiresAt - now()), refresh_expires_at: sess.expiresAt } };
  const maxAge = (sess.expiresAt - now()) / 1000;
  setCookie(req, res, 'dm_at', sess.access, maxAge, '/');
  setCookie(req, res, 'dm_rt', sess.refresh, maxAge, '/api/auth');
  return {};
}
function closeSessionSockets(sessionId) {
  for (const set of sockets.values()) for (const ws of set) if (ws.sessionId === sessionId) ws.close(4001, 'revoked');
}
async function revokeUserSessions(userId, exceptId) {
  await db.run('UPDATE sessions SET revoked=1 WHERE user_id=? AND id!=? AND revoked=0', [userId, exceptId || 0]);
  for (const ws of sockets.get(userId) || []) if (ws.sessionId !== exceptId) ws.close(4001, 'revoked');
}

/* --------------------------------------------------------------- realtime */
function sendTo(userId, payload) {
  const set = sockets.get(userId);
  if (!set) return;
  const data = JSON.stringify(payload);
  for (const ws of set) if (ws.readyState === 1) ws.send(data);
}
async function chatMemberIds(chatId) { return (await db.all('SELECT user_id FROM members WHERE chat_id=?', [chatId])).map(r => r.user_id); }
async function broadcastChat(chatId, payload, exceptUser) {
  for (const id of await chatMemberIds(chatId)) if (id !== exceptUser) sendTo(id, payload);
}

/* ---------------------------------------------------------------- messages */
async function msgOut(m, viewerId) {
  const s = await getUser(m.sender_id);
  let reply = null;
  if (m.reply_to) {
    const r = await db.get('SELECT * FROM messages WHERE id=?', [m.reply_to]);
    if (r) {
      const rs = await getUser(r.sender_id);
      reply = { id: r.id, text: r.deleted ? '' : r.text.slice(0, 120), deleted: !!r.deleted, name: rs ? rs.display_name : '', owner_id: r.sender_id };
    }
  }
  let file = null;
  if (m.file_id && !m.deleted) {
    const f = await db.get('SELECT id,name,mime,size FROM files WHERE id=?', [m.file_id]);
    if (f) file = f;
  }
  const gift = m.gift_id && !m.deleted && hooks.giftOut ? await hooks.giftOut(m.gift_id) : null;
  const rx = {};
  for (const r of await db.all('SELECT emoji,user_id FROM reactions WHERE message_id=?', [m.id])) (rx[r.emoji] = rx[r.emoji] || []).push(r.user_id);
  return {
    id: m.id, chat_id: m.chat_id, kind: m.kind, text: m.deleted ? '' : m.text, deleted: !!m.deleted,
    sender: { id: s.id, username: s.username, display_name: s.display_name, rank: s.rank, rank_label: P.RANK_LABELS[s.rank], has_avatar: !!s.avatar_file, is_bot: !!s.is_bot },
    expires_at: m.expires_at || null,
    poll: m.kind === 'poll' && !m.deleted && hooks.pollOut ? await hooks.pollOut(m.id, viewerId) : undefined,
    reply, forward_from: m.forward_from, file, gift, created_at: m.created_at, edited_at: m.edited_at,
    reactions: Object.entries(rx).map(([emoji, users]) => ({ emoji, users }))
  };
}

// "Delivered" means a device of the recipient has received the message (socket open or the chat loaded).
async function markDelivered(chatId, userId, upToId) {
  const r = await db.run('UPDATE members SET last_delivered_id=? WHERE chat_id=? AND user_id=? AND last_delivered_id<?', [upToId, chatId, userId, upToId]);
  if (r.changes) await broadcastChat(chatId, { t: 'delivered', chat_id: chatId, user_id: userId, message_id: upToId }, userId);
}
// The platform OWNER counts as the owner of every chat they are a member of. Nobody in a chat can remove or demote them.
async function memberRow(chatId, userId) {
  const r = await db.get('SELECT m.*, u.rank FROM members m JOIN users u ON u.id=m.user_id WHERE m.chat_id=? AND m.user_id=?', [chatId, userId]);
  if (r && r.rank === 'OWNER') r.role = 'owner';
  return r;
}
const isChatAdmin = (mem) => mem && (mem.role === 'owner' || mem.role === 'admin');

// Returns an error string if `user` may not post into `chat`.
async function sendBlock(chat, user) {
  const mem = await memberRow(chat.id, user.id);
  if (!mem) return 'not_member';
  if (chat.type !== 'dm' && (mem.role === 'member' || mem.role === 'moderator') && hooks.isMuted && await hooks.isMuted(chat.id, user.id)) return 'muted';
  if (chat.type === 'channel' && !isChatAdmin(mem)) return 'channel_readonly';
  if (chat.slow_seconds && chat.type !== 'dm' && mem.role !== 'owner' && mem.role !== 'admin') {      // slow mode: staff above moderator are exempt
    const last = await db.get("SELECT created_at FROM messages WHERE chat_id=? AND sender_id=? AND kind!='sys' AND deleted=0 ORDER BY id DESC LIMIT 1", [chat.id, user.id]);
    if (last && now() - last.created_at < chat.slow_seconds * 1000) return 'slow_mode';
  }
  if (chat.type === 'dm') {
    const other = await db.get('SELECT user_id FROM members WHERE chat_id=? AND user_id!=?', [chat.id, user.id]);
    if (other) {
      if (await isBlocked(other.user_id, user.id) || await isBlocked(user.id, other.user_id)) return 'blocked';
      const ou = await getUser(other.user_id);
      if (ou && ou.priv_who_can_message === 'contacts' && !await isContact(other.user_id, user.id)) return 'contacts_only';
    }
  }
  return null;
}

const SAFE_MIME = /^(image\/(png|jpeg|gif|webp)|video\/(mp4|webm)|audio\/(webm|ogg|mpeg|mp4|wav|x-m4a|aac))$/;
function normMime(m) { return String(m || '').split(';')[0].trim().toLowerCase(); }

async function createMessage(chat, user, { text, kind, file_id, reply_to, forward_from, gift_id, sys_kind, onCreate }) {
  text = String(text || '').slice(0, 4000);
  let file = null;
  if (file_id) {
    file = await db.get('SELECT id,mime FROM files WHERE id=? AND owner_id=?', [String(file_id), user.id]);
    if (!file) return { error: 'bad_file' };
  }
  if (!text.trim() && !file && !gift_id) return { error: 'empty' };
  if (reply_to) {
    const rid = toId(reply_to);
    const r = rid ? await db.get('SELECT chat_id FROM messages WHERE id=?', [rid]) : null;
    if (!r || r.chat_id !== chat.id) return { error: 'bad_reply' };
  }
  let k = gift_id ? 'gift' : sys_kind === 'call' ? 'call' : sys_kind === 'mod' ? 'sys' : sys_kind === 'poll' ? 'poll' : 'text';
  if (file) {
    if (file.mime.startsWith('image/')) k = 'image';
    else if (file.mime.startsWith('video/')) k = 'video';
    else if (file.mime.startsWith('audio/') && kind === 'voice') k = 'voice';
    else if (file.mime.startsWith('audio/')) k = 'audio';
    else k = 'file';
  }
  const m = await db.get('INSERT INTO messages(chat_id,sender_id,text,kind,file_id,reply_to,forward_from,created_at,gift_id,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *', [chat.id, user.id, text, k, file ? file.id : null, reply_to ? toId(reply_to) : null, forward_from || null, now(), gift_id || null, chat.ttl_seconds ? now() + chat.ttl_seconds * 1000 : null]);
  if (onCreate) { try { await onCreate(m); } catch (e) { await db.run('DELETE FROM messages WHERE id=?', [m.id]); throw e; } }
  // the sender has implicitly read and received everything up to their own message
  await db.run('UPDATE members SET last_read_id=GREATEST(last_read_id,?), last_delivered_id=GREATEST(last_delivered_id,?) WHERE chat_id=? AND user_id=?', [m.id, m.id, chat.id, user.id]);
  const out = await msgOut(m, user.id);
  const memberIds = await chatMemberIds(chat.id);
  for (const uid of memberIds) {
    sendTo(uid, { t: 'message', message: out });
    if (uid !== user.id && isOnline(uid)) await markDelivered(chat.id, uid, m.id);   // reached an open device
    else if (uid !== user.id && hooks.push && m.kind !== 'call' && m.kind !== 'sys' && !(hooks.pushMuted && await hooks.pushMuted(uid, chat, m, out.reply ? out.reply.owner_id : null))) {
      // nobody is connected: a push wakes the phone. The text is not sent unless PUSH_INCLUDE_TEXT=1.
      const secret = !!chat.secret;
      const preview = secret ? 'Новое секретное сообщение' : process.env.PUSH_INCLUDE_TEXT === '1' && m.kind === 'text' ? String(m.text).slice(0, 80) : (m.kind === 'gift' ? 'Тебе подарили подарок' : 'Новое сообщение');
      hooks.push(uid, { title: secret ? 'Секретный чат' : chat.type === 'dm' ? user.display_name : (chat.title || 'Чат') + ': ' + user.display_name, body: preview, tag: 'chat' + chat.id, data: { type: 'message', chat_id: chat.id } });
    }
  }
  // bots get their updates; game progress (XP, missions, achievements) counts messages to real people
  let hasBot = false;
  if (hooks.afterMessage && m.kind !== 'call' && m.kind !== 'sys') { try { hasBot = await hooks.afterMessage(chat, user, m, memberIds); } catch (e) { console.error('[bots] afterMessage:', e.message); } }
  if (hooks.event && !user.is_bot && (m.kind === 'text' || m.kind === 'image' || m.kind === 'video' || m.kind === 'voice' || m.kind === 'audio' || m.kind === 'file')) hooks.event(user.id, 'message', { dm: chat.type === 'dm' && !hasBot });
  return { message: out };
}

/* -------------------------------------------------------------- middleware */
const FORCE_HTTPS = process.env.FORCE_HTTPS === '1' || !!process.env.RENDER;
app.use((req, res, next) => {
  if (FORCE_HTTPS) {
    // Behind Render's proxy: send plain-HTTP visitors to HTTPS and tell browsers to stay on HTTPS.
    if (!req.secure && req.path !== '/api/health') return res.redirect(308, 'https://' + req.headers.host + req.originalUrl);
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  next();
});
app.use(express.json({ limit: '100kb' }));

// CORS: only the Android app (and origins listed in CORS_ORIGINS) may call the API from another origin.
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && CORS_ORIGINS().includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-dm, x-dm-client');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Connection check for the apps and for Render's health check. It also proves the database answers.
app.get('/api/health', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try { await db.ping(); res.json({ ok: true, db: true, version: APP_VERSION, uptime: Math.round(process.uptime()), time: now() }); }
  catch (e) { res.status(503).json({ ok: false, db: false, version: APP_VERSION }); }
});

// CSRF defence in addition to SameSite=Strict cookies, plus a request limit per address
app.use('/api', (req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-dm'] !== '1') return fail(res, 403, 'csrf');
  if (limited('api:' + req.ip, 900, 60000)) return fail(res, 429, 'rate_limited');
  next();
});

const SUPPORT_ALLOWED = [
  ['GET', /^\/me$/], ['GET', /^\/me\/sessions$/], ['GET', /^\/me\/security-log$/],
  ['DELETE', /^\/me\/sessions\/\d+$/], ['POST', /^\/support\/exit$/], ['GET', /^\/config$/]
];

async function authenticate(req, res, next) {
  const ck = parseCookies(req);
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  // A support session (cookie only) takes priority and is heavily restricted.
  const sup = bearer ? null : await findSession(ck.dm_support);
  if (sup && sup.support_by) {
    const target = await getUser(sup.user_id), staff = await getUser(sup.support_by);
    if (target && staff) {
      req.session = sup; req.user = target; req.support = staff;
      const ok = SUPPORT_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path));
      if (!ok) return fail(res, 403, 'support_mode_restricted');
      return next();
    }
  }
  const s = await findSession(bearer ? bearer[1] : ck.dm_at);
  if (!s || s.support_by) return fail(res, 401, 'unauthorized');
  const u = await getUser(s.user_id);
  if (!u) return fail(res, 401, 'unauthorized');
  if (u.banned) return fail(res, 403, 'banned', { reason: u.ban_reason });
  req.session = s; req.user = u;
  const t = now();
  if (t - s.last_used > 60000) {
    await db.run('UPDATE sessions SET last_used=? WHERE id=?', [t, s.id]);
    await db.run('UPDATE users SET last_seen=? WHERE id=?', [t, u.id]);
  }
  next();
}
const need = (perm) => (req, res, next) => (P.can(req.user, perm) ? next() : fail(res, 403, 'forbidden'));
const needAny = (...perms) => (req, res, next) => (perms.some(p => P.can(req.user, p)) ? next() : fail(res, 403, 'forbidden'));

/* --------------------------------------------------------------- public API */
const router = express.Router();

router.get('/config', async (req, res) => {
  const latest = await db.get('SELECT version,notes,created_at FROM updates ORDER BY id DESC LIMIT 1') || null;
  res.json({
    app_version: APP_VERSION, registration_open: await getSetting('registration_open') === '1',
    announcement: await getSetting('announcement'), min_version: await getSetting('min_version'),
    needs_owner: !await ownerExists(), latest_update: latest
  });
});

const RESERVED = ['admin', 'owner', 'root', 'system', 'support', 'moderator', 'darkmessenger', 'dark_messenger', 'darkclient', 'dark_client', 'darkai', 'dark_ai', 'telegram'];
const validUsername = (u) => /^[a-z0-9_]{3,24}$/.test(u);

async function registerUser(req, res, { username, password, display_name, rank }) {
  username = String(username || '').trim().toLowerCase();
  password = String(password || '');
  display_name = String(display_name || '').trim().slice(0, 40) || username;
  if (!validUsername(username)) return fail(res, 400, 'bad_username');
  if (password.length < 8 || password.length > 200) return fail(res, 400, 'weak_password');
  if (await db.get('SELECT 1 FROM users WHERE lower(username)=?', [username])) return fail(res, 409, 'username_taken');
  if (await db.get('SELECT 1 FROM chats WHERE handle=?', [username])) return fail(res, 409, 'username_taken');
  const ph = P.hashSecret(password);
  const code = P.newRecoveryCode();
  const rh = P.hashSecret(code);
  const t = now();
  let user;
  try {
    user = await db.tx(async (q) => {
      const u = await q.get('INSERT INTO users(username,display_name,pass_hash,pass_salt,recovery_hash,recovery_salt,rank,created_at,last_seen,coins) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *', [username, display_name, ph.hash, ph.salt, rh.hash, rh.salt, rank || 'USER', t, t, WELCOME_COINS]);
      await q.run("INSERT INTO coin_ledger(user_id,delta,balance_after,reason,created_at) VALUES(?,?,?,'welcome',?)", [u.id, WELCOME_COINS, WELCOME_COINS, t]);
      return u;
    });
  } catch (e) {
    // two people took the same name at the same moment, or a second OWNER was attempted
    if (e.code === '23505') return e.constraint === 'users_single_owner' ? fail(res, 403, 'owner_exists') : fail(res, 409, 'username_taken');
    throw e;
  }
  return { user, code };
}
const deviceName = (b) => (b && typeof b.device === 'string' ? b.device : undefined);

router.post('/auth/register', async (req, res) => {
  if (limited('reg:' + req.ip, 10, 3600000)) return fail(res, 429, 'rate_limited');
  if (await getSetting('registration_open') !== '1') return fail(res, 403, 'registration_closed');
  const b = req.body || {};
  if (RESERVED.includes(String(b.username || '').trim().toLowerCase())) return fail(res, 400, 'reserved_username');
  // Only these fields are taken from the request. The rank is always USER here.
  const r = await registerUser(req, res, { username: b.username, password: b.password, display_name: b.display_name, rank: 'USER' });
  if (!r) return;
  const sess = await createSession(req, r.user, { device: deviceName(b) });
  req.user = r.user; await audit(req, 'auth.register', { target_user_id: r.user.id });
  res.json(Object.assign({ user: await userSelf(r.user), recovery_code: r.code }, attachSession(req, res, sess)));
});

router.get('/setup/status', async (req, res) => res.json({ needs_owner: !await ownerExists() }));

let SETUP_CODE = process.env.OWNER_SETUP_CODE || crypto.randomBytes(9).toString('base64url');
router.post('/setup/owner', async (req, res) => {
  if (limited('setup:' + req.ip, 10, 600000)) return fail(res, 429, 'rate_limited');
  if (await ownerExists()) return fail(res, 403, 'owner_exists');
  const b = req.body || {};
  const a = Buffer.from(String(b.code || '')), c = Buffer.from(SETUP_CODE);
  if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) return fail(res, 403, 'bad_setup_code');
  const r = await registerUser(req, res, { username: b.username, password: b.password, display_name: b.display_name, rank: 'OWNER' });
  if (!r) return;
  const sess = await createSession(req, r.user, { device: deviceName(b) });
  req.user = r.user;
  await audit(req, 'owner.setup', { target_user_id: r.user.id, details: 'OWNER' });
  res.json(Object.assign({ user: await userSelf(r.user), recovery_code: r.code }, attachSession(req, res, sess)));
});

router.post('/auth/login', async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim().toLowerCase();
  const t = now();
  const recentFails = (await db.get('SELECT COUNT(*) n FROM auth_events WHERE ok=0 AND created_at>? AND (username=? OR ip=?)', [t - 600000, username, req.ip || ''])).n;
  if (recentFails >= 8 || limited('login:' + req.ip, 30, 600000)) return fail(res, 429, 'too_many_attempts');
  const u = await db.get('SELECT * FROM users WHERE lower(username)=?', [username]);
  let ok = false;
  if (u && !u.is_bot) ok = P.verifySecret(String(b.password || ''), u.pass_hash, u.pass_salt);
  else P.verifySecret(String(b.password || ''), '00'.repeat(64), '00'); // equalise timing
  await db.run('INSERT INTO auth_events(username,ok,ip,created_at) VALUES(?,?,?,?)', [username.slice(0, 60), ok ? 1 : 0, req.ip || '', t]);
  if (!ok) return fail(res, 401, 'bad_credentials');
  if (u.banned) return fail(res, 403, 'banned', { reason: u.ban_reason });
  const sess = await createSession(req, u, { device: deviceName(b) });
  req.user = u; await audit(req, 'auth.login', { target_user_id: u.id });
  res.json(Object.assign({ user: await userSelf(u) }, attachSession(req, res, sess)));
});

// Exchanges the refresh token for a new pair. The old refresh token stops working immediately.
// If an already-used refresh token shows up again (outside the race window) the session is closed:
// that means somebody copied the token.
router.post('/auth/refresh', async (req, res) => {
  if (limited('refresh:' + (req.ip || ''), 600, 600000)) return fail(res, 429, 'rate_limited');   // many phones can share one address (mobile carrier NAT)
  const rt = String(isNative(req) ? (req.body || {}).refresh_token || '' : parseCookies(req).dm_rt || '');
  if (!rt) return fail(res, 401, 'unauthorized');
  const h = P.sha256(rt), t = now();
  const s = await db.get('SELECT * FROM sessions WHERE refresh_hash=? AND support_by IS NULL', [h]);
  if (!s) {
    const old = await db.get('SELECT * FROM sessions WHERE prev_refresh_hash=? AND support_by IS NULL', [h]);
    if (old && !old.revoked) {
      if (t - (old.rotated_at || 0) <= REFRESH_GRACE()) return fail(res, 409, 'refresh_race');
      await db.run('UPDATE sessions SET revoked=1 WHERE id=?', [old.id]);
      closeSessionSockets(old.id);
      await audit({ user: await getUser(old.user_id), ip: req.ip }, 'auth.refresh_reuse', { target_user_id: old.user_id, details: 'session ' + old.id + ' closed' });
    }
    return fail(res, 401, 'unauthorized');
  }
  if (s.revoked || s.expires_at < t || s.created_at + SESSION_MAX() < t) return fail(res, 401, 'unauthorized');
  const u = await getUser(s.user_id);
  if (!u || u.banned) return fail(res, 401, 'unauthorized');
  const tok = newTokens();
  const accessExpiresAt = t + ACCESS_TTL();
  const expiresAt = Math.min(t + REFRESH_TTL(), s.created_at + SESSION_MAX());
  const r = await db.run('UPDATE sessions SET prev_refresh_hash=refresh_hash, refresh_hash=?, rotated_at=?, access_hash=?, access_expires_at=?, expires_at=?, last_used=? WHERE id=? AND refresh_hash=?',
    [P.sha256(tok.refresh), t, P.sha256(tok.access), accessExpiresAt, expiresAt, t, s.id, h]);
  if (!r.changes) return fail(res, 409, 'refresh_race');   // another request rotated it a moment ago
  res.json(Object.assign({ ok: true }, attachSession(req, res, { access: tok.access, refresh: tok.refresh, accessExpiresAt, expiresAt })));
});

router.post('/auth/recover', async (req, res) => {
  if (limited('rec:' + req.ip, 8, 3600000)) return fail(res, 429, 'rate_limited');
  const b = req.body || {};
  const u = await db.get('SELECT * FROM users WHERE username=?', [String(b.username || '').trim().toLowerCase()]);
  const code = String(b.recovery_code || '').trim().toUpperCase();
  const pw = String(b.new_password || '');
  if (pw.length < 8) return fail(res, 400, 'weak_password');
  const ok = u && !u.is_bot ? P.verifySecret(code, u.recovery_hash, u.recovery_salt) : (P.verifySecret(code, '00'.repeat(64), '00'), false);
  if (!ok) return fail(res, 401, 'bad_recovery');
  const ph = P.hashSecret(pw), newCode = P.newRecoveryCode(), rh = P.hashSecret(newCode);
  await db.run('UPDATE users SET pass_hash=?,pass_salt=?,recovery_hash=?,recovery_salt=? WHERE id=?', [ph.hash, ph.salt, rh.hash, rh.salt, u.id]);
  await revokeUserSessions(u.id);
  req.user = u; await audit(req, 'auth.recover', { target_user_id: u.id });
  res.json({ ok: true, recovery_code: newCode });
});

/* ------------------------------------------------- everything below is authed */
router.use(authenticate);

router.post('/auth/logout', async (req, res) => {
  await db.run('UPDATE sessions SET revoked=1 WHERE id=?', [req.session.id]);
  closeSessionSockets(req.session.id);
  clearCookie(req, res, 'dm_at', '/'); clearCookie(req, res, 'dm_rt', '/api/auth');
  res.json({ ok: true });
});

// One-time ticket (valid 30 seconds) for opening the WebSocket, so tokens never appear in a URL.
router.post('/auth/ws-ticket', async (req, res) => {
  const tk = P.randomToken(24);
  await db.run('DELETE FROM ws_tickets WHERE expires_at<?', [now()]);
  await db.run('INSERT INTO ws_tickets(hash,session_id,expires_at) VALUES(?,?,?)', [P.sha256(tk), req.session.id, now() + 30000]);
  res.json({ ticket: tk });
});

router.get('/me', async (req, res) => {
  const me = await userSelf(req.user);
  res.json({ user: me, support: req.support ? { by: req.support.display_name, expires_at: req.session.expires_at } : null });
});

router.patch('/me', async (req, res) => {
  const b = req.body || {}, u = req.user, sets = [], vals = [];
  if (b.display_name !== undefined) { const v = String(b.display_name).trim().slice(0, 40); if (!v) return fail(res, 400, 'bad_name'); sets.push('display_name=?'); vals.push(v); }
  if (b.bio !== undefined) { sets.push('bio=?'); vals.push(String(b.bio).slice(0, 300)); }
  if (b.status_text !== undefined) { sets.push('status_text=?'); vals.push(String(b.status_text).slice(0, 60)); }
  if (b.accent !== undefined && ['green', 'cyan', 'violet', 'amber'].includes(b.accent)) {
    if (b.accent !== 'green' && !['VIP', 'OWNER', 'OWNER2', 'ADMIN', 'MODERATOR', 'DARK_CLIENT'].includes(u.rank)) return fail(res, 403, 'vip_only');
    sets.push('accent=?'); vals.push(b.accent);
  }
  if (b.username !== undefined) {
    const nu = String(b.username).trim().toLowerCase();
    if (nu !== u.username) {
      if (!validUsername(nu)) return fail(res, 400, 'bad_username');
      if (RESERVED.includes(nu) && u.rank === 'USER') return fail(res, 400, 'reserved_username');
      if (await db.get('SELECT 1 FROM users WHERE username=?', [nu]) || await db.get('SELECT 1 FROM chats WHERE handle=?', [nu])) return fail(res, 409, 'username_taken');
      // short names (3-4 letters) are "premium": a one-time price in DARK coins, shown to the user before they confirm
      const price = u.rank === 'USER' ? G.shortNamePrice(nu) : 0;
      if (price) {
        if (Number(b.confirm_price) !== price) return fail(res, 402, 'price_required', { price });
        try {
          await db.tx(async (q) => {
            await hooks.addCoins(q, u.id, -price, 'username', nu);
            await q.run('UPDATE users SET username=? WHERE id=?', [nu, u.id]);
          });
        } catch (e) {
          if (e.code === '23505') return fail(res, 409, 'username_taken');
          if (e.status) return fail(res, e.status, e.code);
          throw e;
        }
        hooks.pushWallet && hooks.pushWallet(u.id, (await getUser(u.id)).coins);
      } else { sets.push('username=?'); vals.push(nu); }
    }
  }
  // note: rank, perms, banned etc. are never accepted from this endpoint
  if (sets.length) await db.run(`UPDATE users SET ${sets.join(',')} WHERE id=?`, [...vals, u.id]);
  res.json({ user: await userSelf(await getUser(u.id)) });
});

router.put('/me/privacy', async (req, res) => {
  const b = req.body || {}, u = req.user;
  const ls = ['all', 'contacts', 'nobody'].includes(b.last_seen) ? b.last_seen : u.priv_last_seen;
  const wm = ['all', 'contacts'].includes(b.who_can_message) ? b.who_can_message : u.priv_who_can_message;
  const rr = b.read_receipts === undefined ? u.priv_read_receipts : (b.read_receipts ? 1 : 0);
  const nt = b.notif_enabled === undefined ? u.notif_enabled : (b.notif_enabled ? 1 : 0);
  await db.run('UPDATE users SET priv_last_seen=?,priv_who_can_message=?,priv_read_receipts=?,notif_enabled=? WHERE id=?', [ls, wm, rr, nt, u.id]);
  res.json({ user: await userSelf(await getUser(u.id)) });
});

router.post('/me/password', async (req, res) => {
  const b = req.body || {}, u = req.user;
  if (!P.verifySecret(String(b.old_password || ''), u.pass_hash, u.pass_salt)) return fail(res, 401, 'bad_credentials');
  const pw = String(b.new_password || '');
  if (pw.length < 8) return fail(res, 400, 'weak_password');
  const ph = P.hashSecret(pw);
  await db.run('UPDATE users SET pass_hash=?,pass_salt=? WHERE id=?', [ph.hash, ph.salt, u.id]);
  await revokeUserSessions(u.id, req.session.id);
  await audit(req, 'auth.password_change', { target_user_id: u.id });
  res.json({ ok: true });
});

router.get('/me/sessions', async (req, res) => {
  const rows = await db.all('SELECT id,device,created_at,last_used,support_by FROM sessions WHERE user_id=? AND revoked=0 AND expires_at>? ORDER BY last_used DESC', [req.user.id, now()]);
  res.json({ sessions: rows.map(r => ({ id: r.id, device: r.device, created_at: r.created_at, last_used: r.last_used, support: !!r.support_by, current: r.id === req.session.id })) });
});
router.delete('/me/sessions/:id', async (req, res) => {
  const s = await db.get('SELECT * FROM sessions WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
  if (!s) return fail(res, 404, 'not_found');
  await db.run('UPDATE sessions SET revoked=1 WHERE id=?', [s.id]);
  await audit(req, 'session.revoke', { target_user_id: req.user.id, details: 'session ' + s.id });
  res.json({ ok: true });
});

router.get('/me/security-log', async (req, res) => {
  const rows = await db.all("SELECT action,actor_name,details,created_at FROM audit_logs WHERE target_user_id=? AND (action LIKE 'support.%' OR action LIKE 'auth.%' OR action LIKE 'session.%' OR action LIKE 'rank.%' OR action LIKE 'user.%') ORDER BY id DESC LIMIT 50", [req.user.id]);
  res.json({ log: rows });
});

/* ---- support mode: the user consents by creating a short-lived code ---- */
router.post('/me/support-grant', async (req, res) => {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.run('UPDATE support_grants SET revoked=1 WHERE user_id=? AND used=0', [req.user.id]);
  const h = P.hashSecret(code);
  await db.run('INSERT INTO support_grants(user_id,code_hash,expires_at) VALUES(?,?,?)', [req.user.id, h.hash + ':' + h.salt, now() + 15 * 60000]);
  await audit(req, 'support.grant_created', { target_user_id: req.user.id });
  res.json({ code, expires_at: now() + 15 * 60000 });
});
router.delete('/me/support-grant', async (req, res) => {
  await db.run('UPDATE support_grants SET revoked=1 WHERE user_id=? AND used=0', [req.user.id]);
  await audit(req, 'support.grant_revoked', { target_user_id: req.user.id });
  res.json({ ok: true });
});

router.post('/support/start', need('support_login'), async (req, res) => {
  if (req.support) return fail(res, 400, 'already_in_support');
  if (limited('sup:' + req.user.id, 10, 600000)) return fail(res, 429, 'rate_limited');
  const b = req.body || {};
  const target = await db.get('SELECT * FROM users WHERE username=?', [String(b.username || '').trim().toLowerCase()]);
  const code = String(b.code || '').trim();
  const fail1 = async () => { await audit(req, 'support.start_denied', { target: String(b.username || '').slice(0, 40) }); return fail(res, 403, 'bad_support_code'); };
  if (!target || target.id === req.user.id || target.rank === 'OWNER') return await fail1();
  const g = await db.get('SELECT * FROM support_grants WHERE user_id=? AND used=0 AND revoked=0 AND expires_at>? ORDER BY id DESC LIMIT 1', [target.id, now()]);
  if (!g) return await fail1();
  const [hash, salt] = g.code_hash.split(':');
  if (!P.verifySecret(code, hash, salt)) return await fail1();
  // atomic: two requests with the same code cannot both succeed
  if (!(await db.run('UPDATE support_grants SET used=1 WHERE id=? AND used=0', [g.id])).changes) return await fail1();
  const sess = await createSession(req, target, { ttl: 30 * 60000, support_by: req.user.id, device: 'support: ' + req.user.username });
  setCookie(req, res, 'dm_support', sess.access, 1800);
  await audit(req, 'support.session_start', { target_user_id: target.id, details: 'expires in 30 min; messages hidden' });
  sendTo(target.id, { t: 'support_started', by: req.user.display_name });
  res.json({ ok: true, expires_in: 1800 });
});
router.post('/support/exit', async (req, res) => {
  if (req.support) {
    await db.run('UPDATE sessions SET revoked=1 WHERE id=?', [req.session.id]);
    await audit(req, 'support.session_end', { target_user_id: req.user.id });
  }
  clearCookie(req, res, 'dm_support');
  res.json({ ok: true });
});

/* ---- avatar and files ---- */
const rawBody = express.raw({ type: () => true, limit: '30mb' });

async function saveFile(req, res, owner, name, mime, buf, maxBytes) {
  if (!buf || !buf.length) return fail(res, 400, 'empty_file');
  if (buf.length > maxBytes) return fail(res, 413, 'file_too_large');
  const id = crypto.randomBytes(16).toString('hex');
  await db.run('INSERT INTO files(id,owner_id,name,mime,size,created_at,data) VALUES(?,?,?,?,?,?,?)', [id, owner.id, name, mime, buf.length, now(), buf]);
  return id;
}
const cleanName = (n) => String(n || 'file').replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 100) || 'file';

router.post('/me/avatar', rawBody, async (req, res) => {
  const mime = normMime(req.headers['content-type']);
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) return fail(res, 400, 'bad_image');
  const id = await saveFile(req, res, req.user, 'avatar', mime, req.body, 2 * 1024 * 1024);
  if (!id || res.headersSent) return;
  await db.run('UPDATE users SET avatar_file=? WHERE id=?', [id, req.user.id]);
  if (hooks.event) hooks.event(req.user.id, 'avatar');
  res.json({ user: await userSelf(await getUser(req.user.id)) });
});
router.get('/users/:id/avatar', async (req, res) => {
  const u = await getUser(req.params.id);
  if (!u || !u.avatar_file) return fail(res, 404, 'not_found');
  const f = await db.get('SELECT mime,data FROM files WHERE id=?', [u.avatar_file]);
  if (!f) return fail(res, 404, 'not_found');
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.end(f.data);
});

router.post('/files', rawBody, async (req, res) => {
  const maxMb = Math.min(Number(await getSetting('max_file_mb')) || 10, MAX_FILE_MB);
  let mime = normMime(req.headers['content-type']);
  if (!SAFE_MIME.test(mime)) mime = 'application/octet-stream';
  const id = await saveFile(req, res, req.user, cleanName(req.query.name), mime, req.body, maxMb * 1024 * 1024);
  if (!id || res.headersSent) return;
  res.json({ file: await db.get('SELECT id,name,mime,size FROM files WHERE id=?', [id]) });
});
router.get('/files/:id', async (req, res) => {
  const f = await db.get('SELECT id,owner_id,name,mime FROM files WHERE id=?', [String(req.params.id).slice(0, 64)]);
  if (!f) return fail(res, 404, 'not_found');
  const allowed = f.owner_id === req.user.id ||
    await db.get('SELECT 1 FROM messages m JOIN members mem ON mem.chat_id=m.chat_id WHERE m.file_id=? AND mem.user_id=? AND m.deleted=0', [f.id, req.user.id]);
  if (!allowed) return fail(res, 404, 'not_found');
  res.setHeader('Content-Type', f.mime);
  const inline = SAFE_MIME.test(f.mime);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  const d = await db.get('SELECT data FROM files WHERE id=?', [f.id]);
  res.end(d.data);
});

/* ---- users, contacts, blocks ---- */
const like = (s) => '%' + String(s).replace(/[\\%_]/g, c => '\\' + c) + '%';

router.get('/users/search', async (req, res) => {
  const s = String(req.query.q || '').trim().replace(/^@(?=[^#])/, '');
  if (s.length < 2) return res.json({ users: [] });
  if (/^#\d{4,12}$/.test(s)) {       // "#1000123": the exact DARK ID
    const one = await db.get('SELECT * FROM users WHERE dark_id=? AND banned=0 AND id NOT IN (SELECT user_id FROM blocks WHERE blocked_id=?)', [Number(s.slice(1)), req.user.id]);
    return res.json({ users: one ? [await userPub(one, req.user.id)] : [] });
  }
  const rows = await db.all("SELECT * FROM users WHERE banned=0 AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\') AND id NOT IN (SELECT user_id FROM blocks WHERE blocked_id=?) LIMIT 20", [like(s), like(s), req.user.id]);
  res.json({ users: await Promise.all(rows.map(async u => await userPub(u, req.user.id))) });
});
router.get('/users/:id', async (req, res) => {
  const u = await getUser(req.params.id);
  if (!u || u.banned) return fail(res, 404, 'not_found');
  const c = await db.get('SELECT status FROM contacts WHERE user_id=? AND contact_id=?', [req.user.id, u.id]);
  const inc = await db.get("SELECT 1 FROM contacts WHERE user_id=? AND contact_id=? AND status='pending'", [u.id, req.user.id]);
  res.json({ user: await userPub(u, req.user.id), contact: c ? c.status : (inc ? 'incoming' : null), blocked: await isBlocked(req.user.id, u.id) });
});

router.get('/contacts', async (req, res) => {
  const out = await db.all("SELECT c.contact_id id, c.status FROM contacts c WHERE c.user_id=?", [req.user.id]);
  const inc = await db.all("SELECT user_id id FROM contacts WHERE contact_id=? AND status='pending'", [req.user.id]);
  res.json({
    contacts: await Promise.all(out.filter(r => r.status === 'accepted').map(async r => await userPub(await getUser(r.id), req.user.id))),
    outgoing: await Promise.all(out.filter(r => r.status === 'pending').map(async r => await userPub(await getUser(r.id), req.user.id))),
    incoming: await Promise.all(inc.map(async r => await userPub(await getUser(r.id), req.user.id)))
  });
});
router.post('/contacts/request', async (req, res) => {
  const t = await getUser((req.body || {}).user_id);
  if (!t || t.id === req.user.id || t.banned) return fail(res, 404, 'not_found');
  if (t.is_bot) return fail(res, 400, 'bot_no_contact');
  if (await isBlocked(t.id, req.user.id) || await isBlocked(req.user.id, t.id)) return fail(res, 403, 'blocked');
  if (await isContact(req.user.id, t.id)) return res.json({ status: 'accepted' });
  const rev = await db.get("SELECT 1 FROM contacts WHERE user_id=? AND contact_id=? AND status='pending'", [t.id, req.user.id]);
  const tm = now();
  if (rev) {
    await db.run("UPDATE contacts SET status='accepted' WHERE user_id=? AND contact_id=?", [t.id, req.user.id]);
    await db.run("INSERT INTO contacts VALUES(?,?, 'accepted', ?) ON CONFLICT (user_id,contact_id) DO UPDATE SET status='accepted'", [req.user.id, t.id, tm]);
    sendTo(t.id, { t: 'contacts_update' });
    if (hooks.event) { hooks.event(req.user.id, 'friend', { via: (req.body || {}).via }); hooks.event(t.id, 'friend'); }
    return res.json({ status: 'accepted' });
  }
  await db.run("INSERT INTO contacts VALUES(?,?, 'pending', ?) ON CONFLICT DO NOTHING", [req.user.id, t.id, tm]);
  sendTo(t.id, { t: 'contacts_update' });
  if (hooks.event && (req.body || {}).via === 'qr') hooks.event(req.user.id, 'qr_request');
  res.json({ status: 'pending' });
});
router.post('/contacts/:id/accept', async (req, res) => {
  const oid = toId(req.params.id);
  const r = oid && await db.get("SELECT 1 FROM contacts WHERE user_id=? AND contact_id=? AND status='pending'", [oid, req.user.id]);
  if (!r) return fail(res, 404, 'not_found');
  await db.run("UPDATE contacts SET status='accepted' WHERE user_id=? AND contact_id=?", [oid, req.user.id]);
  await db.run("INSERT INTO contacts VALUES(?,?, 'accepted', ?) ON CONFLICT (user_id,contact_id) DO UPDATE SET status='accepted'", [req.user.id, oid, now()]);
  sendTo(oid, { t: 'contacts_update' });
  if (hooks.event) { hooks.event(req.user.id, 'friend'); hooks.event(oid, 'friend'); }
  res.json({ ok: true });
});
router.delete('/contacts/:id', async (req, res) => {
  await db.run('DELETE FROM contacts WHERE (user_id=? AND contact_id=?) OR (user_id=? AND contact_id=?)', [req.user.id, req.params.id, req.params.id, req.user.id]);
  sendTo(Number(req.params.id), { t: 'contacts_update' });
  res.json({ ok: true });
});
router.get('/blocks', async (req, res) => {
  res.json({ blocked: await Promise.all((await db.all('SELECT blocked_id id FROM blocks WHERE user_id=?', [req.user.id])).map(async r => await userPub(await getUser(r.id), req.user.id))) });
});
router.post('/blocks/:id', async (req, res) => {
  const t = await getUser(req.params.id);
  if (!t || t.id === req.user.id) return fail(res, 404, 'not_found');
  await db.run('INSERT INTO blocks VALUES(?,?) ON CONFLICT DO NOTHING', [req.user.id, t.id]);
  await db.run('DELETE FROM contacts WHERE (user_id=? AND contact_id=?) OR (user_id=? AND contact_id=?)', [req.user.id, t.id, t.id, req.user.id]);
  res.json({ ok: true });
});
router.delete('/blocks/:id', async (req, res) => {
  await db.run('DELETE FROM blocks WHERE user_id=? AND blocked_id=?', [req.user.id, req.params.id]);
  res.json({ ok: true });
});

/* ---- chats ---- */
async function chatSummary(c, viewerId) {
  const mem = await memberRow(c.id, viewerId);
  const lastRow = await db.get('SELECT * FROM messages WHERE chat_id=? AND deleted=0 ORDER BY id DESC LIMIT 1', [c.id]);
  const out = {
    id: c.id, type: c.type, title: c.title, description: c.description, handle: c.handle,
    my_role: mem ? mem.role : null, owner_id: c.owner_id, secret: !!c.secret, ttl_seconds: c.ttl_seconds, slow_seconds: c.slow_seconds,
    unread: mem ? (await db.get('SELECT COUNT(*) n FROM messages WHERE chat_id=? AND id>? AND sender_id!=? AND deleted=0', [c.id, mem.last_read_id, viewerId])).n : 0,
    last: lastRow ? await msgOut(lastRow, viewerId) : null,
    members_count: (await db.get('SELECT COUNT(*) n FROM members WHERE chat_id=?', [c.id])).n,
    created_at: c.created_at
  };
  if (c.type === 'dm') {
    const other = await db.get('SELECT user_id FROM members WHERE chat_id=? AND user_id!=?', [c.id, viewerId]);
    const ou = other && await getUser(other.user_id);
    if (ou) {
      out.peer = await userPub(ou, viewerId);
      out.title = ou.display_name;
      out.blocked = await isBlocked(viewerId, ou.id) || await isBlocked(ou.id, viewerId);
      const om = await memberRow(c.id, ou.id);
      out.peer_read = ou.priv_read_receipts && om ? om.last_read_id : null;
      out.peer_delivered = om ? om.last_delivered_id : 0;
    }
  }
  return out;
}

router.get('/chats', async (req, res) => {
  const rows = await db.all('SELECT c.* FROM chats c JOIN members m ON m.chat_id=c.id WHERE m.user_id=?', [req.user.id]);
  const list = await Promise.all(rows.map(async c => await chatSummary(c, req.user.id)));
  list.sort((a, b) => ((b.last ? b.last.created_at : b.created_at) - (a.last ? a.last.created_at : a.created_at)));
  res.json({ chats: list });
});
router.get('/chats/public', async (req, res) => {
  const s = String(req.query.q || '').trim().replace(/^@/, '');
  if (s.length < 2) return res.json({ chats: [] });
  const rows = await db.all("SELECT * FROM chats WHERE type!='dm' AND handle IS NOT NULL AND (handle LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\') LIMIT 20", [like(s), like(s)]);
  res.json({ chats: await Promise.all(rows.map(async c => await chatSummary(c, req.user.id))) });
});

async function getOrCreateDm(me, t) {
  const key = Math.min(t.id, me.id) + ':' + Math.max(t.id, me.id);
  let c = await db.get('SELECT * FROM chats WHERE dm_key=?', [key]);
  if (!c) {
    // dm_key is unique: if both people open the chat at once, the loser just reads the winner's row
    c = await db.get("INSERT INTO chats(type,dm_key,created_at) VALUES('dm',?,?) ON CONFLICT (dm_key) DO NOTHING RETURNING *", [key, now()]);
    if (!c) c = await db.get('SELECT * FROM chats WHERE dm_key=?', [key]);
    else {
    await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'member', ?)", [c.id, me.id, now()]);
    await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'member', ?)", [c.id, t.id, now()]);
    sendTo(t.id, { t: 'chat_update', chat_id: c.id });
    }
  }
  return c;
}
router.post('/chats/dm', async (req, res) => {
  const t = await getUser((req.body || {}).user_id);
  if (!t || t.banned) return fail(res, 404, 'not_found');
  if (t.id === req.user.id) return fail(res, 400, 'self_dm');
  if (await isBlocked(t.id, req.user.id)) return fail(res, 403, 'blocked');
  const c = await getOrCreateDm(req.user, t);
  res.json({ chat: await chatSummary(c, req.user.id) });
});

router.post('/chats', async (req, res) => {
  const b = req.body || {};
  if (!['group', 'channel'].includes(b.type)) return fail(res, 400, 'bad_type');
  const title = String(b.title || '').trim().slice(0, 60);
  if (!title) return fail(res, 400, 'bad_title');
  let handle = b.handle ? String(b.handle).trim().toLowerCase().replace(/^@/, '') : null;
  if (handle) {
    if (!/^[a-z0-9_]{4,32}$/.test(handle)) return fail(res, 400, 'bad_handle');
    if (await db.get('SELECT 1 FROM chats WHERE handle=?', [handle]) || await db.get('SELECT 1 FROM users WHERE username=?', [handle])) return fail(res, 409, 'handle_taken');
  }
  let id;
  try { id = (await db.get('INSERT INTO chats(type,title,description,handle,owner_id,created_at) VALUES(?,?,?,?,?,?) RETURNING id', [b.type, title, String(b.description || '').slice(0, 300), handle, req.user.id, now()])).id; }
  catch (e) { if (e.code === '23505') return fail(res, 409, 'handle_taken'); throw e; }
  await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'owner', ?)", [id, req.user.id, now()]);
  for (const uid of (Array.isArray(b.members) ? b.members : []).slice(0, 200)) {
    const u = await getUser(uid);
    if (u && !u.banned && u.id !== req.user.id && !await isBlocked(u.id, req.user.id)) {
      await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'member', ?) ON CONFLICT DO NOTHING", [id, u.id, now()]);
      sendTo(u.id, { t: 'chat_update', chat_id: id });
    }
  }
  res.json({ chat: await chatSummary(await db.get('SELECT * FROM chats WHERE id=?', [id]), req.user.id) });
});

async function loadChat(req, res, adminOnly) {
  const cid = toId(req.params.id);
  const c = cid ? await db.get('SELECT * FROM chats WHERE id=?', [cid]) : null;
  if (!c) { fail(res, 404, 'not_found'); return null; }
  const mem = await memberRow(c.id, req.user.id);
  if (!mem) { fail(res, 403, 'not_member'); return null; }
  if (adminOnly && !isChatAdmin(mem)) { fail(res, 403, 'chat_admin_only'); return null; }
  return { c, mem };
}

router.get('/chats/:id', async (req, res) => {
  const c = await db.get('SELECT * FROM chats WHERE id=?', [req.params.id]);
  if (!c) return fail(res, 404, 'not_found');
  const mem = await memberRow(c.id, req.user.id);
  if (!mem && !(c.type !== 'dm' && (c.handle || req.user.rank === 'OWNER'))) return fail(res, 403, 'not_member');
  const out = await chatSummary(c, req.user.id);
  if (mem) {
    const memberRows = await db.all("SELECT m.user_id, CASE WHEN u.rank='OWNER' THEN 'owner' ELSE m.role END role FROM members m JOIN users u ON u.id=m.user_id WHERE m.chat_id=? ORDER BY m.joined_at LIMIT 500", [c.id]);
    out.members = await Promise.all(memberRows.map(async r => Object.assign(await userPub(await getUser(r.user_id), req.user.id), { role: r.role })));
    out.pinned = null;
    if (hooks.botsInChat) out.bots = await hooks.botsInChat(c.id);
    if (c.pinned_id) {
      const pm = await db.get('SELECT * FROM messages WHERE id=? AND deleted=0', [c.pinned_id]);
      out.pinned = pm ? await msgOut(pm, req.user.id) : null;
    }
  }
  out.joined = !!mem;
  res.json({ chat: out });
});

router.patch('/chats/:id', async (req, res) => {
  const r = await loadChat(req, res, true); if (!r) return;
  if (r.c.type === 'dm') return fail(res, 400, 'bad_type');
  const b = req.body || {}, sets = [], vals = [];
  if (b.title !== undefined) { const v = String(b.title).trim().slice(0, 60); if (!v) return fail(res, 400, 'bad_title'); sets.push('title=?'); vals.push(v); }
  if (b.description !== undefined) { sets.push('description=?'); vals.push(String(b.description).slice(0, 300)); }
  if (b.handle !== undefined) {
    const h = b.handle ? String(b.handle).trim().toLowerCase().replace(/^@/, '') : null;
    if (h) {
      if (!/^[a-z0-9_]{4,32}$/.test(h)) return fail(res, 400, 'bad_handle');
      if (h !== r.c.handle && (await db.get('SELECT 1 FROM chats WHERE handle=?', [h]) || await db.get('SELECT 1 FROM users WHERE username=?', [h]))) return fail(res, 409, 'handle_taken');
    }
    sets.push('handle=?'); vals.push(h);
  }
  if (sets.length) await db.run(`UPDATE chats SET ${sets.join(',')} WHERE id=?`, [...vals, r.c.id]);
  await broadcastChat(r.c.id, { t: 'chat_update', chat_id: r.c.id });
  res.json({ ok: true });
});
router.delete('/chats/:id', async (req, res) => {
  const r = await loadChat(req, res); if (!r) return;
  if (r.c.type === 'dm') return fail(res, 400, 'bad_type');
  if (r.mem.role !== 'owner') return fail(res, 403, 'chat_owner_only');
  const ids = await chatMemberIds(r.c.id);
  await db.run('DELETE FROM chats WHERE id=?', [r.c.id]);
  ids.forEach(id => sendTo(id, { t: 'chat_removed', chat_id: r.c.id }));
  res.json({ ok: true });
});

router.post('/chats/:id/join', async (req, res) => {
  const c = await db.get('SELECT * FROM chats WHERE id=?', [req.params.id]);
  const platformOwner = req.user.rank === 'OWNER';     // the OWNER may enter any group or channel, private ones too
  if (!c || c.type === 'dm' || (!c.handle && !platformOwner)) return fail(res, 404, 'not_found');
  if (!platformOwner && hooks.isBanned && await hooks.isBanned(c.id, req.user.id)) return fail(res, 403, 'banned_from_chat');
  const ins = await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'member', ?) ON CONFLICT DO NOTHING", [c.id, req.user.id, now()]);
  if (platformOwner && ins.changes && hooks.ownerJoined) await hooks.ownerJoined(c, req.user);
  await broadcastChat(c.id, { t: 'chat_update', chat_id: c.id });
  res.json({ chat: await chatSummary(c, req.user.id) });
});
router.post('/chats/:id/leave', async (req, res) => {
  const r = await loadChat(req, res); if (!r) return;
  if (r.c.type === 'dm') return fail(res, 400, 'bad_type');
  if (r.mem.role === 'owner' && !(req.user.rank === 'OWNER' && r.c.owner_id !== req.user.id)) return fail(res, 400, 'owner_cannot_leave');
  await db.run('DELETE FROM members WHERE chat_id=? AND user_id=?', [r.c.id, req.user.id]);
  await broadcastChat(r.c.id, { t: 'chat_update', chat_id: r.c.id });
  res.json({ ok: true });
});
router.post('/chats/:id/members', async (req, res) => {
  const r = await loadChat(req, res, true); if (!r) return;
  if (r.c.type === 'dm') return fail(res, 400, 'bad_type');
  const u = await getUser((req.body || {}).user_id);
  if (!u || u.banned || await isBlocked(u.id, req.user.id)) return fail(res, 404, 'not_found');
  if (u.rank !== 'OWNER' && hooks.isBanned && await hooks.isBanned(r.c.id, u.id)) return fail(res, 403, 'banned_from_chat');
  const added = await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'member', ?) ON CONFLICT DO NOTHING", [r.c.id, u.id, now()]);
  await broadcastChat(r.c.id, { t: 'chat_update', chat_id: r.c.id });
  if (added.changes && u.id !== req.user.id && hooks.push) hooks.push(u.id, { title: 'Приглашение', body: req.user.display_name + ' добавил(а) тебя в «' + (r.c.title || 'чат') + '»', tag: 'invite' + r.c.id, data: { type: 'invite', chat_id: String(r.c.id) } });
  res.json({ ok: true });
});
router.delete('/chats/:id/members/:uid', async (req, res) => {
  const r = await loadChat(req, res, true); if (!r) return;
  const tm = await memberRow(r.c.id, req.params.uid);
  if (!tm || tm.role === 'owner') return fail(res, 400, 'cannot_remove');
  if (tm.role === 'admin' && r.mem.role !== 'owner') return fail(res, 403, 'chat_owner_only');
  await db.run('DELETE FROM members WHERE chat_id=? AND user_id=?', [r.c.id, req.params.uid]);
  sendTo(Number(req.params.uid), { t: 'chat_removed', chat_id: r.c.id });
  await broadcastChat(r.c.id, { t: 'chat_update', chat_id: r.c.id });
  res.json({ ok: true });
});
router.patch('/chats/:id/members/:uid', async (req, res) => {
  const r = await loadChat(req, res); if (!r) return;
  if (r.mem.role !== 'owner') return fail(res, 403, 'chat_owner_only');
  const role = (req.body || {}).role;
  const tm = await memberRow(r.c.id, req.params.uid);
  if (!tm || tm.role === 'owner' || !['admin', 'moderator', 'member'].includes(role)) return fail(res, 400, 'bad_request');
  await db.run('UPDATE members SET role=? WHERE chat_id=? AND user_id=?', [role, r.c.id, req.params.uid]);
  await broadcastChat(r.c.id, { t: 'chat_update', chat_id: r.c.id });
  res.json({ ok: true });
});

router.get('/chats/:id/messages', async (req, res) => {
  const r = await loadChat(req, res); if (!r) return;
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const before = toId(req.query.before) || 9e15;
  const rows = await db.all('SELECT * FROM messages WHERE chat_id=? AND id<? AND deleted=0 AND (expires_at IS NULL OR expires_at>?) ORDER BY id DESC LIMIT ?', [r.c.id, before, now(), limit]);
  const maxId = rows.reduce((a, m) => Math.max(a, m.id), 0);
  if (maxId) await markDelivered(r.c.id, req.user.id, maxId);
  res.json({ messages: await Promise.all(rows.reverse().map(async m => await msgOut(m, req.user.id))), has_more: rows.length === limit });
});
router.post('/chats/:id/messages', async (req, res) => {
  const r = await loadChat(req, res); if (!r) return;
  if (limited('msg:' + req.user.id, 60, 60000)) return fail(res, 429, 'rate_limited');
  const blocked = await sendBlock(r.c, req.user);
  if (blocked) return fail(res, 403, blocked);
  // Only these fields come from the client. gift_id and sys_kind are set by the server alone, otherwise anyone could forge a gift or a call.
  const b = req.body || {};
  // /kick, /ban, /mute ... in groups and channels are moderation commands, not messages
  if (hooks.modCommand && r.c.type !== 'dm' && hooks.isModCommand(b.text)) {
    const done = await hooks.modCommand(req.user, r.c, r.mem, b);
    return res.status(done.status || 200).json(done.body);
  }
  const out = await createMessage(r.c, req.user, { text: b.text, kind: b.kind, file_id: b.file_id, reply_to: b.reply_to });
  if (out.error) return fail(res, 400, out.error);
  res.json(out);
});
router.post('/chats/:id/read', async (req, res) => {
  const r = await loadChat(req, res); if (!r) return;
  const mid = toId((req.body || {}).message_id) || 0;
  await db.run('UPDATE members SET last_read_id=GREATEST(last_read_id,?), last_delivered_id=GREATEST(last_delivered_id,?) WHERE chat_id=? AND user_id=?', [mid, mid, r.c.id, req.user.id]);
  if (req.user.priv_read_receipts) await broadcastChat(r.c.id, { t: 'read', chat_id: r.c.id, user_id: req.user.id, message_id: mid }, req.user.id);
  res.json({ ok: true });
});
router.post('/chats/:id/pin', async (req, res) => {
  const r = await loadChat(req, res); if (!r) return;
  if (r.c.type !== 'dm' && !isChatAdmin(r.mem)) return fail(res, 403, 'chat_admin_only');
  const mid = (req.body || {}).message_id;
  if (mid) {
    const m = await db.get('SELECT 1 FROM messages WHERE id=? AND chat_id=? AND deleted=0', [mid, r.c.id]);
    if (!m) return fail(res, 404, 'not_found');
  }
  await db.run('UPDATE chats SET pinned_id=? WHERE id=?', [mid || null, r.c.id]);
  await broadcastChat(r.c.id, { t: 'chat_update', chat_id: r.c.id });
  res.json({ ok: true });
});

/* ---- single message actions ---- */
async function loadMsg(req, res) {
  const m = await db.get('SELECT * FROM messages WHERE id=?', [req.params.id]);
  if (!m || m.deleted) { fail(res, 404, 'not_found'); return null; }
  const mem = await memberRow(m.chat_id, req.user.id);
  if (!mem) { fail(res, 404, 'not_found'); return null; }
  return { m, mem, c: await db.get('SELECT * FROM chats WHERE id=?', [m.chat_id]) };
}
router.patch('/messages/:id', async (req, res) => {
  const r = await loadMsg(req, res); if (!r) return;
  if (r.m.sender_id !== req.user.id) return fail(res, 403, 'forbidden');
  if (r.m.kind === 'gift' || r.m.kind === 'call' || r.m.kind === 'sys' || r.m.kind === 'poll') return fail(res, 400, 'not_editable');
  const text = String((req.body || {}).text || '').slice(0, 4000);
  if (!text.trim() && !r.m.file_id) return fail(res, 400, 'empty');
  await db.run('UPDATE messages SET text=?, edited_at=? WHERE id=?', [text, now(), r.m.id]);
  const m = await db.get('SELECT * FROM messages WHERE id=?', [r.m.id]);
  for (const uid of await chatMemberIds(r.m.chat_id)) sendTo(uid, { t: 'message_edit', message: await msgOut(m, uid) });
  res.json({ message: await msgOut(m, req.user.id) });
});
router.delete('/messages/:id', async (req, res) => {
  const r = await loadMsg(req, res); if (!r) return;
  if (r.m.sender_id !== req.user.id && !(r.c.type !== 'dm' && hooks.canDeleteMessage && await hooks.canDeleteMessage(r.c, r.mem, r.m))) return fail(res, 403, 'forbidden');
  await db.run('UPDATE messages SET deleted=1, text=\'\' WHERE id=?', [r.m.id]);
  if (r.c.pinned_id === r.m.id) await db.run('UPDATE chats SET pinned_id=NULL WHERE id=?', [r.c.id]);
  await broadcastChat(r.m.chat_id, { t: 'message_delete', chat_id: r.m.chat_id, id: r.m.id });
  res.json({ ok: true });
});
router.post('/messages/:id/react', async (req, res) => {
  const r = await loadMsg(req, res); if (!r) return;
  const emoji = String((req.body || {}).emoji || '').slice(0, 8);
  if (!emoji) return fail(res, 400, 'bad_emoji');
  const ex = await db.get('SELECT 1 FROM reactions WHERE message_id=? AND user_id=? AND emoji=?', [r.m.id, req.user.id, emoji]);
  if (ex) await db.run('DELETE FROM reactions WHERE message_id=? AND user_id=? AND emoji=?', [r.m.id, req.user.id, emoji]);
  else { await db.run('INSERT INTO reactions VALUES(?,?,?)', [r.m.id, req.user.id, emoji]); if (hooks.event) hooks.event(req.user.id, 'react'); }
  const m = await db.get('SELECT * FROM messages WHERE id=?', [r.m.id]);
  for (const uid of await chatMemberIds(r.m.chat_id)) sendTo(uid, { t: 'message_edit', message: await msgOut(m, uid) });
  res.json({ ok: true });
});
router.post('/messages/:id/forward', async (req, res) => {
  const r = await loadMsg(req, res); if (!r) return;
  if (r.m.kind === 'gift' || r.m.kind === 'call' || r.m.kind === 'sys' || r.m.kind === 'poll') return fail(res, 400, 'not_forwardable');
  if (r.c.secret) return fail(res, 403, 'secret_no_forward');
  const target = await db.get('SELECT * FROM chats WHERE id=?', [(req.body || {}).chat_id]);
  if (!target) return fail(res, 404, 'not_found');
  const blocked = await sendBlock(target, req.user);
  if (blocked) return fail(res, 403, blocked);
  const sender = await getUser(r.m.sender_id);
  // forwarded copy keeps the file by cloning the file row to the forwarder
  let fid = null;
  if (r.m.file_id) {
    fid = crypto.randomBytes(16).toString('hex');
    await db.run('INSERT INTO files(id,owner_id,name,mime,size,created_at,data) SELECT ?,?,name,mime,size,?,data FROM files WHERE id=?', [fid, req.user.id, now(), r.m.file_id]);
  }
  const kind = r.m.kind === 'voice' ? 'voice' : undefined;
  const comment = String((req.body || {}).comment || '').trim().slice(0, 1000);
  if (comment) { const cm = await createMessage(target, req.user, { text: comment }); if (cm.error) return fail(res, 400, cm.error); }
  const out = await createMessage(target, req.user, { text: r.m.text, kind, file_id: fid, forward_from: sender.display_name });
  if (out.error) return fail(res, 400, out.error);
  res.json(out);
});
// reports (message, person, chat) are in reports.js

router.get('/search/messages', async (req, res) => {
  const s = String(req.query.q || '').trim();
  if (s.length < 2) return res.json({ results: [] });
  const rows = await db.all("SELECT m.* FROM messages m JOIN members mem ON mem.chat_id=m.chat_id AND mem.user_id=? JOIN chats sc ON sc.id=m.chat_id AND NOT sc.secret WHERE m.deleted=0 AND m.kind!='sys' AND m.text LIKE ? ESCAPE '\\' ORDER BY m.id DESC LIMIT 30", [req.user.id, like(s)]);
  res.json({ results: await Promise.all(rows.map(async m => {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [m.chat_id]);
    return { message: await msgOut(m, req.user.id), chat: await chatSummary(c, req.user.id) };
  })) });
});

router.post('/bugs', async (req, res) => {
  const text = String((req.body || {}).text || '').trim().slice(0, 2000);
  if (text.length < 5) return fail(res, 400, 'too_short');
  if (limited('bug:' + req.user.id, 10, 3600000)) return fail(res, 429, 'rate_limited');
  await db.run('INSERT INTO bug_reports(user_id,text,created_at) VALUES(?,?,?)', [req.user.id, text, now()]);
  res.json({ ok: true });
});

/* ----------------------------------------------------------------- panel */
const panel = express.Router();
panel.use(need('panel.view'));

const ago = (ms) => now() - ms;

panel.get('/dashboard', async (req, res) => {
  res.json({
    users: (await db.get('SELECT COUNT(*) n FROM users')).n,
    online: sockets.size,
    messages_24h: (await db.get('SELECT COUNT(*) n FROM messages WHERE created_at>?', [ago(DAY)])).n,
    open_reports: (await db.get("SELECT COUNT(*) n FROM reports WHERE status='open'")).n,
    open_bugs: (await db.get("SELECT COUNT(*) n FROM bug_reports WHERE status='open'")).n,
    banned: (await db.get('SELECT COUNT(*) n FROM users WHERE banned=1')).n,
    version: APP_VERSION
  });
});

panel.get('/stats', need('stats'), async (req, res) => {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setTime(start.getTime() - i * DAY);
    const end = start.getTime() + DAY;
    days.push({
      day: start.toISOString().slice(0, 10),
      messages: (await db.get('SELECT COUNT(*) n FROM messages WHERE created_at>=? AND created_at<?', [start.getTime(), end])).n,
      new_users: (await db.get('SELECT COUNT(*) n FROM users WHERE created_at>=? AND created_at<?', [start.getTime(), end])).n
    });
  }
  res.json({
    days,
    users: (await db.get('SELECT COUNT(*) n FROM users')).n,
    messages: (await db.get('SELECT COUNT(*) n FROM messages WHERE deleted=0')).n,
    chats: await db.all('SELECT type, COUNT(*) n FROM chats GROUP BY type'),
    ranks: await db.all('SELECT rank, COUNT(*) n FROM users GROUP BY rank'),
    files: await db.get('SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM files')
  });
});

panel.get('/users', need('users.manage'), async (req, res) => {
  const s = String(req.query.q || '').trim();
  const rank = req.query.rank;
  let sql = 'SELECT * FROM users WHERE 1=1', args = [];
  if (s) { sql += " AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')"; args.push(like(s), like(s)); }
  if (rank && P.RANKS[rank]) { sql += ' AND rank=?'; args.push(rank); }
  sql += ' ORDER BY id DESC LIMIT 100';
  res.json({ users: await Promise.all((await db.all(sql, [...args])).map(async u => Object.assign(await userPub(u, req.user.id), { created_at: u.created_at, last_seen_real: u.last_seen, ban_reason: u.ban_reason, owner2_perms: u.rank === 'OWNER2' ? JSON.parse(u.owner2_perms || '[]') : undefined }))) });
});
panel.get('/users/:id', need('users.manage'), async (req, res) => {
  const u = await getUser(req.params.id);
  if (!u) return fail(res, 404, 'not_found');
  res.json({
    user: Object.assign(await userPub(u, req.user.id), { created_at: u.created_at, last_seen_real: u.last_seen, ban_reason: u.ban_reason }),
    sessions: await db.all('SELECT id,device,created_at,last_used FROM sessions WHERE user_id=? AND revoked=0 AND expires_at>?', [u.id, now()]),
    chats: (await db.get('SELECT COUNT(*) n FROM members WHERE user_id=?', [u.id])).n,
    reports_against: (await db.get('SELECT COUNT(*) n FROM reports WHERE target_user_id=?', [u.id])).n,
    log: await db.all('SELECT action,actor_name,details,created_at FROM audit_logs WHERE target_user_id=? ORDER BY id DESC LIMIT 20', [u.id])
  });
});
panel.post('/users/:id/ban', need('users.ban'), async (req, res) => {
  const t = await getUser(req.params.id);
  if (t && t.rank === 'OWNER') return fail(res, 403, 'owner_protected');      // the OWNER can not be banned by anybody
  if (!t || !P.outranks(req.user, t)) return fail(res, 403, 'forbidden');
  const banned = (req.body || {}).banned ? 1 : 0;
  const reason = String((req.body || {}).reason || '').slice(0, 200);
  await db.run('UPDATE users SET banned=?, ban_reason=? WHERE id=?', [banned, banned ? reason : '', t.id]);
  if (banned) await revokeUserSessions(t.id);
  await audit(req, banned ? 'user.ban' : 'user.unban', { target_user_id: t.id, details: reason });
  res.json({ ok: true });
});
panel.post('/users/:id/rank', needAny('ranks.cosmetic'), async (req, res) => {
  const t = await getUser(req.params.id);
  const newRank = String((req.body || {}).rank || '');
  if (!t || !P.canAssignRank(req.user, t, newRank)) return fail(res, 403, 'forbidden');
  await db.run('UPDATE users SET rank=?, owner2_perms=? WHERE id=?', [newRank, newRank === 'OWNER2' ? t.owner2_perms : '[]', t.id]);
  await audit(req, 'rank.set', { target_user_id: t.id, details: newRank });
  sendTo(t.id, { t: 'me_update' });
  res.json({ ok: true });
});
panel.post('/owner2/:id', need('*'), async (req, res) => {
  const t = await getUser(req.params.id);
  if (!t || t.rank !== 'OWNER2') return fail(res, 400, 'not_owner2');
  const perms = (Array.isArray((req.body || {}).perms) ? req.body.perms : []).filter(p => P.OWNER2_GRANTABLE.includes(p));
  await db.run('UPDATE users SET owner2_perms=? WHERE id=?', [JSON.stringify(perms), t.id]);
  await audit(req, 'owner2.perms', { target_user_id: t.id, details: perms.join(',') });
  sendTo(t.id, { t: 'me_update' });
  res.json({ ok: true, perms });
});
panel.post('/users/:id/revoke-sessions', need('users.manage'), async (req, res) => {
  const t = await getUser(req.params.id);
  if (!t || (t.id !== req.user.id && !P.outranks(req.user, t))) return fail(res, 403, 'forbidden');
  await revokeUserSessions(t.id, t.id === req.user.id ? req.session.id : 0);
  await audit(req, 'session.revoke_all', { target_user_id: t.id });
  res.json({ ok: true });
});
// Owner-only: replaces a user's recovery code after the owner verified the person out of band.
panel.post('/users/:id/reset-recovery', need('*'), async (req, res) => {
  const t = await getUser(req.params.id);
  if (!t || t.rank === 'OWNER') return fail(res, 403, 'forbidden');
  const code = P.newRecoveryCode(), rh = P.hashSecret(code);
  await db.run('UPDATE users SET recovery_hash=?, recovery_salt=? WHERE id=?', [rh.hash, rh.salt, t.id]);
  await revokeUserSessions(t.id);
  await audit(req, 'user.recovery_reset', { target_user_id: t.id, details: 'sessions revoked' });
  res.json({ recovery_code: code });
});

panel.get('/reports', need('reports.manage'), async (req, res) => {
  const rows = await db.all("SELECT * FROM reports ORDER BY (status='open') DESC, id DESC LIMIT 100");
  res.json({ reports: await Promise.all(rows.map((r) => hooks.reportOut(r, true))) });
});
panel.post('/reports/:id', need('reports.manage'), async (req, res) => {
  const st = (req.body || {}).status;
  if (!['open', 'resolved', 'dismissed'].includes(st)) return fail(res, 400, 'bad_status');
  const r = await db.get('SELECT * FROM reports WHERE id=?', [toId(req.params.id) || 0]);
  if (!r) return fail(res, 404, 'not_found');
  const note = String((req.body || {}).note || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
  await db.run('UPDATE reports SET status=?, resolved_by=?, resolved_at=?, resolution=? WHERE id=?', [st, st === 'open' ? null : req.user.id, st === 'open' ? null : now(), st === 'open' ? '' : note, r.id]);
  await audit(req, 'report.' + st, { target: 'report ' + r.id, details: note });
  if (st !== 'open') sendTo(r.reporter_id, { t: 'report_update', id: r.id, status: st });
  res.json({ ok: true });
});
panel.delete('/messages/:id', need('messages.delete'), async (req, res) => {
  const m = await db.get('SELECT * FROM messages WHERE id=?', [req.params.id]);
  if (!m) return fail(res, 404, 'not_found');
  await db.run("UPDATE messages SET deleted=1, text='' WHERE id=?", [m.id]);
  await broadcastChat(m.chat_id, { t: 'message_delete', chat_id: m.chat_id, id: m.id });
  await audit(req, 'message.moderated', { target_user_id: m.sender_id, target: 'message ' + m.id });
  res.json({ ok: true });
});

panel.get('/chats', need('groups.manage'), async (req, res) => {
  const type = ['group', 'channel'].includes(req.query.type) ? req.query.type : null;
  const rows = await db.all(`SELECT c.*, (SELECT COUNT(*) FROM members WHERE chat_id=c.id) members, (SELECT COUNT(*) FROM messages WHERE chat_id=c.id AND deleted=0) messages FROM chats c WHERE c.type!='dm' ${type ? 'AND c.type=?' : ''} ORDER BY c.id DESC LIMIT 100`, [...(type ? [type] : [])]);
  res.json({ chats: await Promise.all(rows.map(async c => ({ id: c.id, type: c.type, title: c.title, handle: c.handle, members: c.members, messages: c.messages, owner: (await getUser(c.owner_id) || {}).username }))) });
});
panel.delete('/chats/:id', need('groups.manage'), async (req, res) => {
  const c = await db.get("SELECT * FROM chats WHERE id=? AND type!='dm'", [req.params.id]);
  if (!c) return fail(res, 404, 'not_found');
  const ids = await chatMemberIds(c.id);
  await db.run('DELETE FROM chats WHERE id=?', [c.id]);
  ids.forEach(id => sendTo(id, { t: 'chat_removed', chat_id: c.id }));
  await audit(req, 'chat.delete', { target: c.type + ' ' + c.title });
  res.json({ ok: true });
});

panel.get('/bugs', need('bug_reports'), async (req, res) => {
  res.json({
    bugs: await db.all('SELECT b.id,b.text,b.status,b.created_at,u.username FROM bug_reports b JOIN users u ON u.id=b.user_id ORDER BY (b.status=\'open\') DESC, b.id DESC LIMIT 100'),
    errors: await db.all('SELECT message, route, COUNT(*) n, MAX(created_at) AS last_at FROM error_logs WHERE created_at>? GROUP BY message, route ORDER BY n DESC LIMIT 20', [ago(7 * DAY)])
  });
});
panel.post('/bugs/:id', need('bug_reports'), async (req, res) => {
  const st = (req.body || {}).status;
  if (!['open', 'fixed', 'wontfix'].includes(st)) return fail(res, 400, 'bad_status');
  await db.run('UPDATE bug_reports SET status=? WHERE id=?', [st, req.params.id]);
  await audit(req, 'bug.' + st, { target: 'bug ' + req.params.id });
  res.json({ ok: true });
});

panel.get('/logs', needAny('security_reports'), async (req, res) => {
  const a = req.query.action ? String(req.query.action) : null;
  const rows = a
    ? await db.all("SELECT * FROM audit_logs WHERE action LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 200", [like(a)])
    : await db.all('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200');
  res.json({ logs: await Promise.all(rows.map(async r => ({ id: r.id, actor: r.actor_name, action: r.action, target_user: r.target_user_id && (await getUser(r.target_user_id) || {}).username, target: r.target, details: r.details, ip: r.ip, created_at: r.created_at }))) });
});

panel.get('/settings', need('*'), async (req, res) => {
  res.json({ settings: Object.fromEntries((await db.all('SELECT key,value FROM settings')).map(r => [r.key, r.value])) });
});
panel.put('/settings', need('*'), async (req, res) => {
  const b = req.body || {};
  if (b.registration_open !== undefined) await setSetting('registration_open', b.registration_open ? '1' : '0');
  if (b.announcement !== undefined) await setSetting('announcement', String(b.announcement).slice(0, 300));
  if (b.min_version !== undefined && /^\d+\.\d+\.\d+$/.test(b.min_version)) await setSetting('min_version', b.min_version);
  if (b.max_file_mb !== undefined) await setSetting('max_file_mb', Math.max(1, Math.min(30, Number(b.max_file_mb) || 25)));
  await audit(req, 'settings.update', { details: Object.keys(b).join(',') });
  for (const id of sockets.keys()) sendTo(id, { t: 'config_update' });
  res.json({ ok: true });
});
panel.get('/updates', async (req, res) => res.json({ updates: await db.all('SELECT * FROM updates ORDER BY id DESC LIMIT 50') }));
panel.post('/updates', need('*'), async (req, res) => {
  const b = req.body || {};
  if (!/^\d+\.\d+\.\d+$/.test(String(b.version || '')) || !String(b.notes || '').trim()) return fail(res, 400, 'bad_request');
  await db.run('INSERT INTO updates(version,notes,created_at) VALUES(?,?,?)', [b.version, String(b.notes).slice(0, 1000), now()]);
  await audit(req, 'update.publish', { details: b.version });
  for (const id of sockets.keys()) sendTo(id, { t: 'config_update' });
  res.json({ ok: true });
});

/* ---- DARK AI: real security scanner + optional LLM (needs ANTHROPIC_API_KEY) ---- */
async function securityScan(req) {
  const items = [];
  const add = (title, status, detail) => items.push({ title, status, detail });
  const secure = process.env.SECURE_COOKIES === '1' || req.secure;
  add('HTTPS и защищённые cookie', secure ? 'green' : 'yellow', secure ? 'Cookie отправляются только по HTTPS.' : 'Cookie без флага Secure. Для релиза нужен HTTPS и SECURE_COOKIES=1.');
  const owners = (await db.get("SELECT COUNT(*) n FROM users WHERE rank='OWNER'")).n;
  add('Главный Owner', owners === 1 ? 'green' : 'red', owners === 1 ? 'Ровно один аккаунт OWNER.' : `Найдено аккаунтов OWNER: ${owners}. Должен быть ровно один.`);
  // rank integrity: every elevated rank must be backed by an audit entry written by the server
  const elevated = await db.all("SELECT id,username,rank FROM users WHERE rank!='USER'");
  const bad = [];
  for (const u of elevated) {
    if (!(await db.get("SELECT 1 FROM audit_logs WHERE target_user_id=? AND action IN ('rank.set','owner.setup') AND details=?", [u.id, u.rank]))) bad.push(u);
  }
  add('Целостность рангов', bad.length ? 'red' : 'green', bad.length ? `Ранг без записи в Audit Log: ${bad.map(u => u.username + ' (' + u.rank + ')').join(', ')}. Возможна подмена данных в базе.` : 'Все повышенные ранги подтверждены журналом.');
  const elevCount = elevated.filter(u => P.level(u.rank) >= 60).length;
  add('Пользователи с правами управления', elevCount > 5 ? 'yellow' : 'green', `Owner/Owner 2/Admin/Moderator: ${elevCount}.`);
  const fails = (await db.get('SELECT COUNT(*) n FROM auth_events WHERE ok=0 AND created_at>?', [ago(3600000)])).n;
  add('Неудачные входы за час', fails > 50 ? 'red' : fails > 15 ? 'yellow' : 'green', `Неудачных попыток: ${fails}.`);
  const stale = (await db.get('SELECT COUNT(*) n FROM sessions WHERE revoked=0 AND expires_at>? AND last_used<?', [now(), ago(30 * DAY)])).n;
  add('Старые сессии', stale ? 'yellow' : 'green', stale ? `Активных сессий без использования 30+ дней: ${stale}.` : 'Забытых сессий нет.');
  const sup = (await db.get('SELECT COUNT(*) n FROM sessions WHERE support_by IS NOT NULL AND revoked=0 AND expires_at>?', [now()])).n;
  add('Режим поддержки', sup ? 'yellow' : 'green', sup ? `Открыто сессий поддержки: ${sup}.` : 'Открытых сессий поддержки нет.');
  add('Регистрация', await getSetting('registration_open') === '1' ? 'yellow' : 'green', await getSetting('registration_open') === '1' ? 'Регистрация открыта для всех. Закрой её после набора тестеров, если нужно.' : 'Регистрация закрыта.');
  const errs = (await db.get('SELECT COUNT(*) n FROM error_logs WHERE created_at>?', [ago(DAY)])).n;
  add('Ошибки сервера за сутки', errs > 20 ? 'red' : errs ? 'yellow' : 'green', `Записано ошибок: ${errs}.`);
  add('Хранение паролей', 'green', 'Пароли и коды восстановления хранятся как scrypt-хеши с солью. Токены сессий хранятся как SHA-256.');
  const red = items.filter(i => i.status === 'red'), yellow = items.filter(i => i.status === 'yellow');
  const recommendation = red.length ? 'Исправь красные пункты до релиза: ' + red.map(i => i.title).join(', ') + '.'
    : yellow.length ? 'Критичного нет. Посмотри жёлтые пункты: ' + yellow.map(i => i.title).join(', ') + '.' : 'Всё в порядке.';
  return { items, recommendation, generated_at: now() };
}

panel.get('/security-scan', needAny('security_reports'), async (req, res) => {
  await audit(req, 'ai.security_scan');
  res.json(await securityScan(req));
});
panel.get('/ai/status', needAny('dark_ai'), (req, res) => res.json({ llm: !!process.env.ANTHROPIC_API_KEY }));
panel.post('/ai', needAny('dark_ai'), async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) return fail(res, 503, 'ai_not_configured');
  if (limited('ai:' + req.user.id, 20, 3600000)) return fail(res, 429, 'rate_limited');
  const prompt = String((req.body || {}).prompt || '').trim().slice(0, 2000);
  if (!prompt) return fail(res, 400, 'empty');
  // The model only receives aggregate reports, never message contents or personal data.
  const ctx = {
    scan: await securityScan(req),
    errors: await db.all('SELECT message, route, COUNT(*) n FROM error_logs WHERE created_at>? GROUP BY message, route ORDER BY n DESC LIMIT 10', [ago(7 * DAY)]),
    open_bugs: (await db.all("SELECT text FROM bug_reports WHERE status='open' ORDER BY id DESC LIMIT 10")).map(b => b.text.slice(0, 300))
  };
  await audit(req, 'ai.ask', { details: prompt.slice(0, 120) });
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: process.env.DARK_AI_MODEL || 'claude-sonnet-5-5', max_tokens: 1200,
        system: 'You are DARK AI, the built-in assistant of the DARK MESSENGER owner panel. You analyse security reports and error logs and explain problems in simple Russian. You only analyse, explain and suggest. You cannot change ranks, permissions, protection settings or users, and you must say that the owner has to confirm any change. Never ask for passwords or private messages.',
        messages: [{ role: 'user', content: 'Report data (JSON):\n' + JSON.stringify(ctx) + '\n\nQuestion: ' + prompt }]
      })
    });
    const j = await r.json();
    if (!r.ok) return fail(res, 502, 'ai_error', { detail: (j.error && j.error.message) || '' });
    res.json({ answer: (j.content || []).map(c => c.text || '').join('\n') });
  } catch (e) { fail(res, 502, 'ai_unreachable'); }
});

const ctx = { sockets, db, router, fail, limited, getUser, sendTo, isOnline, isBlocked, isContact, createMessage, getOrCreateDm, memberRow, audit, need, toId, now, P, hooks, userPub, chatSummary, envNum, app, chatMemberIds, broadcastChat, msgOut, isChatAdmin, sendBlock, userSelf };
require('./economy')(ctx);
require('./social')(ctx);
require('./moderation')(ctx);
require('./secret')(ctx);
require('./reports')(ctx);
require('./bots')(ctx);
require('./extras')(ctx);
require('./push')(ctx);
const calls = require('./calls')(ctx);
router.use('/panel', panel);
app.use('/api', router);
app.use('/api', (req, res) => fail(res, 404, 'not_found'));

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: 0 }));

app.use(async (err, req, res, next) => {
  try { await db.run('INSERT INTO error_logs(message,route,created_at) VALUES(?,?,?)', [String(err && err.message || err).slice(0, 300), req.method + ' ' + req.path, now()]); } catch (e) {}
  if (err && err.type === 'entity.too.large') return fail(res, 413, 'too_large');
  if (err && err.type === 'entity.parse.failed') return fail(res, 400, 'bad_json');
  if (err && ['22P02', '22003', '22P05', '22021'].includes(err.code)) return fail(res, 400, 'bad_request');   // malformed value for a column
  if (res.headersSent) return;
  fail(res, 500, 'server_error');
});

/* --------------------------------------------------------------- websocket */
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/ws') return socket.destroy();
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host && !CORS_ORIGINS().includes(origin)) return socket.destroy(); } catch (e) { return socket.destroy(); } }
  // The ticket is single-use and lives 30 seconds. DELETE ... RETURNING makes a replay impossible.
  const ticket = url.searchParams.get('ticket') || '';
  let s = null, u = null;
  try {
    const tk = ticket && await db.get('DELETE FROM ws_tickets WHERE hash=? AND expires_at>? RETURNING session_id', [P.sha256(ticket), now()]);
    const row = tk && await db.get('SELECT * FROM sessions WHERE id=?', [tk.session_id]);
    if (row && !row.revoked && !row.support_by && row.expires_at > now()) { s = row; u = await getUser(s.user_id); }
  } catch (e) { console.error('[ws] upgrade error:', e.message); }
  if (!u || u.banned) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, (ws) => { ws.userId = u.id; ws.sessionId = s.id; wss.emit('connection', ws, req); });
});

async function presenceAudience(userId) {
  return (await db.all("SELECT DISTINCT m2.user_id id FROM members m1 JOIN chats c ON c.id=m1.chat_id AND c.type='dm' JOIN members m2 ON m2.chat_id=c.id AND m2.user_id!=m1.user_id WHERE m1.user_id=?", [userId])).map(r => r.id);
}
async function announcePresence(userId) {
  const u = await getUser(userId); if (!u) return;
  for (const id of await presenceAudience(userId)) sendTo(id, { t: 'presence', user: await userPub(u, id) });
}

wss.on('connection', async (ws) => {
  const id = ws.userId;
  if (!sockets.has(id)) sockets.set(id, new Set());
  sockets.get(id).add(ws);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', async (raw) => {
    try {
      let d; try { d = JSON.parse(raw); } catch (e) { return; }
      if (d && d.t === 'call') return await calls.onMessage(ws, id, d);
      if (d && d.t === 'typing' && toId(d.chat_id) && await memberRow(d.chat_id, id)) {
        if (limited('typing:' + id, 40, 10000)) return;
        const u = await getUser(id);
        await broadcastChat(d.chat_id, { t: 'typing', chat_id: d.chat_id, user_id: id, name: u.display_name }, id);
      }
    } catch (e) { console.error('[ws] message error:', e.message); }
  });
  ws.on('close', async () => {
    const set = sockets.get(id);
    try { await calls.onSocketClosed(id, ws); } catch (e) { console.error('[calls] close error:', e.message); }
    try { if (set) { set.delete(ws); if (!set.size) { sockets.delete(id); await db.run('UPDATE users SET last_seen=? WHERE id=?', [now(), id]); await announcePresence(id); } } }
    catch (e) { if (!/after calling end/.test(e.message)) console.error('[ws] close error:', e.message); }
  });
  // The handlers above are attached first: a client may send its first message right after the socket opens.
  try {
    if (sockets.get(id).size === 1) await announcePresence(id);
    // everything sent while this user was offline is now delivered
    const rows = await db.all('SELECT mem.chat_id, (SELECT MAX(id) FROM messages WHERE chat_id=mem.chat_id) mx FROM members mem WHERE mem.user_id=? AND mem.last_delivered_id < COALESCE((SELECT MAX(id) FROM messages WHERE chat_id=mem.chat_id),0)', [id]);
    for (const r of rows) await markDelivered(r.chat_id, id, r.mx);
  } catch (e) { console.error('[ws] connect error:', e.message); }
});
const heartbeat = setInterval(async () => {
  try {
    for (const set of sockets.values()) for (const ws of [...set]) {
      const s = await db.get('SELECT revoked,expires_at FROM sessions WHERE id=?', [ws.sessionId]);
      if (!s || s.revoked || s.expires_at < now()) { ws.close(4001, 'revoked'); continue; }
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false; ws.ping();
    }
  } catch (e) { console.error('[ws] heartbeat error:', e.message); }
}, 30000);
heartbeat.unref();
// expired secret-chat messages and old bot updates
let sweepOn = false; server.on('listening', () => { sweepOn = true; });
const sweeper = setInterval(async () => { if (!sweepOn) return; for (const f of hooks.sweepers) { try { await f(); } catch (e) { if (!/after calling end|Cannot use a pool/.test(e.message)) console.error('[sweep]', e.message); } } }, envNum('SWEEP_INTERVAL_MS', 5000));
sweeper.unref();

async function start() {
  const r = await migrate();                       // the schema is up to date before the first request
  console.log(`[db] migrations: ${r.applied} applied, ${r.total} total`);
  await new Promise((ok) => server.listen(PORT, ok));
  console.log(`DARK MESSENGER ${APP_VERSION} listening on :${PORT}`);
  if (!await ownerExists()) {
    console.log('\nNo OWNER account yet. Open the app and use the "Owner setup" screen.');
    console.log('One-time setup code: ' + SETUP_CODE + (process.env.OWNER_SETUP_CODE ? '  (from OWNER_SETUP_CODE)' : '') + '\n');
  }
}
async function stop() {
  clearInterval(heartbeat); clearInterval(sweeper);
  for (const set of sockets.values()) for (const ws of set) ws.close(1001, 'restart');
  await new Promise((ok) => server.close(ok));
  await closeDb();
}
if (require.main === module) {
  start().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
  // Render sends SIGTERM on every deploy: finish requests, then close the pool.
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { stop().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 8000).unref(); });
}
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e && e.message || e));
module.exports = { app, server, start, stop, resetLimits: () => buckets.clear(), hooks, SETUP_CODE: () => SETUP_CODE };
