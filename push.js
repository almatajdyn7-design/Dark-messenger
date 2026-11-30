'use strict';
// Push notifications through Firebase Cloud Messaging (HTTP v1 API), sent when the recipient has no open connection.
// Nothing is configured in the source: the service-account key comes from the environment (FIREBASE_SERVICE_ACCOUNT_B64,
// the key file encoded as base64). Without it push is simply off and the rest of the server works as before.
// By default a push carries only the sender's name and "new message": the text of a private message is not sent to Google.
// PUSH_INCLUDE_TEXT=1 adds a short preview.
const crypto = require('crypto');

module.exports = function (ctx) {
  const { db, router, fail, limited, now, hooks, isOnline } = ctx;
  const OAUTH_URL = () => process.env.FCM_OAUTH_URL || 'https://oauth2.googleapis.com/token';
  const FCM_BASE = () => process.env.FCM_API_BASE || 'https://fcm.googleapis.com';

  let account = null, accountRaw = null;
  function loadAccount() {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64 || '';
    if (raw === accountRaw) return account;
    accountRaw = raw; account = null;
    if (!raw) return null;
    try {
      const j = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
      if (j.client_email && j.private_key && j.project_id) account = { email: j.client_email, key: j.private_key, project: j.project_id };
      else console.error('[push] FIREBASE_SERVICE_ACCOUNT_B64 does not look like a service-account key; push is off');
    } catch (e) { console.error('[push] FIREBASE_SERVICE_ACCOUNT_B64 is not valid base64 JSON; push is off'); }
    return account;
  }
  const enabled = () => !!loadAccount();

  const b64u = (b) => Buffer.from(b).toString('base64url');
  let cached = { token: null, exp: 0 };
  async function accessToken() {
    const a = loadAccount(); if (!a) throw new Error('push off');
    if (cached.token && cached.exp - now() > 60000) return cached.token;
    const iat = Math.floor(now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64u(JSON.stringify({ iss: a.email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: OAUTH_URL(), iat, exp: iat + 3600 }));
    const sig = crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), a.key).toString('base64url');
    const r = await fetch(OAUTH_URL(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + body + '.' + sig }), signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('oauth ' + r.status);
    cached = { token: j.access_token, exp: now() + (Number(j.expires_in) || 3600) * 1000 };
    return cached.token;
  }

  async function sendOne(token, n) {
    const a = loadAccount();
    const msg = { token, data: Object.fromEntries(Object.entries(n.data || {}).map(([k, v]) => [k, String(v)])), android: { priority: 'HIGH', notification: { channel_id: 'messages', tag: n.tag || undefined } }, notification: { title: n.title, body: n.body } };
    const r = await fetch(FCM_BASE() + '/v1/projects/' + encodeURIComponent(a.project) + '/messages:send', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await accessToken() }, body: JSON.stringify({ message: msg }), signal: AbortSignal.timeout(10000) });
    if (r.ok) return 'ok';
    const j = await r.json().catch(() => ({}));
    const status = j.error && j.error.status;
    if (r.status === 404 || status === 'NOT_FOUND' || status === 'UNREGISTERED' || (status === 'INVALID_ARGUMENT' && /registration token/i.test(String(j.error.message)))) return 'dead';
    if (r.status === 401) cached = { token: null, exp: 0 };
    return 'error';
  }

  // Sends to every device of the user. Never throws: a failed push must not break sending a message.
  async function notify(userId, n) {
    try {
      if (!enabled() || isOnline(userId)) return;
      const rows = await db.all('SELECT t.token FROM push_tokens t JOIN sessions s ON s.id=t.session_id WHERE t.user_id=? AND s.revoked=0 AND s.expires_at>?', [userId, now()]);
      for (const { token } of rows) {
        const res = await sendOne(token, n);
        if (res === 'dead') await db.run('DELETE FROM push_tokens WHERE token=?', [token]);
        else if (res === 'ok') await db.run('UPDATE push_tokens SET last_ok_at=? WHERE token=?', [now(), token]);
      }
    } catch (e) { console.error('[push] send failed:', e.message); }
  }
  hooks.push = (userId, n) => { notify(userId, n); };   // fire and forget
  hooks.pushEnabled = enabled;

  const validToken = (t) => typeof t === 'string' && /^[\w:.\-]{20,400}$/.test(t);
  router.get('/push/status', (req, res) => res.json({ enabled: enabled(), include_text: process.env.PUSH_INCLUDE_TEXT === '1' }));
  router.post('/push/register', async (req, res) => {
    if (limited('push:' + req.user.id, 30, 600000)) return fail(res, 429, 'rate_limited');
    const token = (req.body || {}).token;
    if (!validToken(token)) return fail(res, 400, 'bad_token');
    // a token belongs to one device: if it was registered by another account (shared phone), it moves to this session
    await db.run('INSERT INTO push_tokens(token,user_id,session_id,platform,created_at) VALUES(?,?,?,?,?) ON CONFLICT (token) DO UPDATE SET user_id=excluded.user_id, session_id=excluded.session_id', [token, req.user.id, req.session.id, 'android', now()]);
    res.json({ ok: true, enabled: enabled() });
  });
  router.delete('/push/register', async (req, res) => {
    const token = (req.body || {}).token;
    if (validToken(token)) await db.run('DELETE FROM push_tokens WHERE token=? AND user_id=?', [token, req.user.id]);
    else await db.run('DELETE FROM push_tokens WHERE session_id=?', [req.session.id]);
    res.json({ ok: true });
  });
  return { notify, enabled };
};
