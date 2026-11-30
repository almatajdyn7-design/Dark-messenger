'use strict';
// End-to-end checks against a real server on a temporary database.
// Needs a PostgreSQL server. TEST_DATABASE_URL must point to an EMPTY throw-away database: the test wipes it.
const assert = require('assert');
if (!process.env.TEST_DATABASE_URL) { console.error('Set TEST_DATABASE_URL to an empty test database, e.g. postgres://postgres@127.0.0.1:5432/dm_test'); process.exit(2); }
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.OWNER_SETUP_CODE = 'test-setup-code';
process.env.REFRESH_GRACE_MS = '1500';
const WebSocket = require('ws');
const { server, resetLimits } = require('../server');
const { db, migrate, close } = require('../db');

let base, port, passed = 0;
class Client {
  constructor(name) { this.name = name; this.jar = {}; }
  cookie() { return Object.entries(this.jar).map(([k, v]) => k + '=' + v).join('; '); }
  async call(method, url, body, raw) {
    const headers = { 'x-dm': '1', cookie: this.cookie() };
    let payload;
    if (raw) { headers['content-type'] = raw.mime; payload = raw.buf; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + '/api' + url, { method, headers, body: payload });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/Max-Age=0/i.test(c) || v === '') delete this.jar[k]; else this.jar[k] = v;
    }
    let j = null; try { j = await r.json(); } catch (e) {}
    return { status: r.status, body: j };
  }
  get(u) { return this.call('GET', u); }
  post(u, b) { return this.call('POST', u, b || {}); }
  patch(u, b) { return this.call('PATCH', u, b || {}); }
  put(u, b) { return this.call('PUT', u, b || {}); }
  del(u) { return this.call('DELETE', u); }
  ws() {
    return new Promise((resolve, reject) => {
      this.post('/auth/ws-ticket').then((r) => {
        if (r.status !== 200) return reject(new Error('no ws ticket ' + r.status));
        const w = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${r.body.ticket}`, { headers: { origin: base } });
        w.events = [];
        w.on('message', d => w.events.push(JSON.parse(d)));
        w.on('open', () => resolve(w)); w.on('error', reject);
      }, reject);
    });
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function t(name, fn) { try { await fn(); passed++; console.log('  ok   ' + name); } catch (e) { console.log('  FAIL ' + name + '\n       ' + (e.stack || e).split('\n').slice(0, 3).join('\n       ')); process.exitCode = 1; } }

(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate({ log: () => {} });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port; base = 'http://127.0.0.1:' + port;
  const owner = new Client('owner'), alice = new Client('alice'), bob = new Client('bob'), carol = new Client('carol'), anon = new Client('anon');
  const reg = async (c, u) => { const r = await c.post('/auth/register', { username: u, password: 'password-' + u, display_name: u.toUpperCase() }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const ids = {};

  console.log('Accounts and ranks');
  await t('server asks for an owner first', async () => { assert.equal((await anon.get('/config')).body.needs_owner, true); });
  await t('owner setup rejects a wrong code', async () => { assert.equal((await anon.post('/setup/owner', { code: 'nope', username: 'boss', password: 'password-boss' })).status, 403); });
  await t('owner setup works once with the right code', async () => {
    const r = await owner.post('/setup/owner', { code: 'test-setup-code', username: 'boss', password: 'password-boss', display_name: 'Boss' });
    assert.equal(r.status, 200); assert.equal(r.body.user.rank, 'OWNER'); assert.ok(r.body.recovery_code);
    assert.equal((await anon.post('/setup/owner', { code: 'test-setup-code', username: 'boss2', password: 'password-boss2' })).status, 403);
  });
  await t('registration cannot choose a rank', async () => {
    const r = await alice.post('/auth/register', { username: 'alice', password: 'password-alice', display_name: 'Alice', rank: 'OWNER', perms: ['*'] });
    assert.equal(r.body.user.rank, 'USER'); ids.alice = r.body.user.id; ids.aliceCode = r.body.recovery_code;
    ids.bob = (await reg(bob, 'bob')).user.id; ids.carol = (await reg(carol, 'carol')).user.id;
  });
  await t('reserved and duplicate usernames are refused', async () => {
    assert.equal((await anon.post('/auth/register', { username: 'owner', password: 'password-x1' })).status, 400);
    assert.equal((await anon.post('/auth/register', { username: 'ALICE', password: 'password-x1' })).status, 409);
  });
  await t('profile update ignores rank, perms and ban fields', async () => {
    const r = await alice.patch('/me', { rank: 'OWNER', perms: ['*'], banned: 0, display_name: 'Alice A' });
    assert.equal(r.body.user.rank, 'USER'); assert.equal(r.body.user.display_name, 'Alice A');
    assert.deepEqual(r.body.user.perms, []);
  });
  await t('USER cannot open the owner panel', async () => {
    for (const u of ['/panel/dashboard', '/panel/users', '/panel/logs', '/panel/security-scan']) assert.equal((await alice.get(u)).status, 403, u);
  });
  await t('API without the CSRF header is refused', async () => {
    const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
  });
  await t('login: wrong password fails, right one works, lockout after repeated failures', async () => {
    const c = new Client('x');
    assert.equal((await c.post('/auth/login', { username: 'bob', password: 'wrong-wrong' })).status, 401);
    assert.equal((await c.post('/auth/login', { username: 'bob', password: 'password-bob' })).status, 200);
    for (let i = 0; i < 9; i++) await new Client('y').post('/auth/login', { username: 'carol', password: 'bad-bad-bad' });
    assert.equal((await new Client('z').post('/auth/login', { username: 'carol', password: 'password-carol' })).status, 429);
    await db.run('DELETE FROM auth_events');
  });
  await t('recovery code resets the password and issues a new code', async () => {
    const c = new Client('rec');
    const r = await c.post('/auth/recover', { username: 'alice', recovery_code: ids.aliceCode, new_password: 'new-password-1' });
    assert.equal(r.status, 200); assert.notEqual(r.body.recovery_code, ids.aliceCode);
    assert.equal((await alice.get('/me')).status, 401, 'old sessions are revoked');
    assert.equal((await alice.post('/auth/login', { username: 'alice', password: 'new-password-1' })).status, 200);
    assert.equal((await c.post('/auth/recover', { username: 'alice', recovery_code: ids.aliceCode, new_password: 'new-password-2' })).status, 401);
  });
  await t('devices: second login is listed and can be revoked', async () => {
    const phone = new Client('phone'); await phone.post('/auth/login', { username: 'alice', password: 'new-password-1', device: 'Phone' });
    const list = (await alice.get('/me/sessions')).body.sessions; assert.ok(list.length >= 2);
    const other = list.find(s => !s.current);
    assert.equal((await alice.del('/me/sessions/' + other.id)).status, 200);
    assert.equal((await phone.get('/me')).status, 401);
  });

  console.log('Messaging');
  let dm, aliceWs, bobWs;
  await t('direct chat: send, realtime delivery, history', async () => {
    bobWs = await bob.ws(); aliceWs = await alice.ws();
    dm = (await alice.post('/chats/dm', { user_id: ids.bob })).body.chat;
    const m = await alice.post(`/chats/${dm.id}/messages`, { text: 'привет, Bob' }); assert.equal(m.status, 200);
    await sleep(150);
    assert.ok(bobWs.events.some(e => e.t === 'message' && e.message.text === 'привет, Bob'));
    const hist = await bob.get(`/chats/${dm.id}/messages`); assert.equal(hist.body.messages.length, 1);
    assert.equal((await bob.get('/chats')).body.chats[0].unread, 1);
    await bob.post(`/chats/${dm.id}/read`, { message_id: hist.body.messages[0].id });
    assert.equal((await bob.get('/chats')).body.chats[0].unread, 0);
  });
  await t('outsiders cannot read or post in a chat', async () => {
    assert.equal((await carol.get(`/chats/${dm.id}/messages`)).status, 403);
    assert.equal((await carol.post(`/chats/${dm.id}/messages`, { text: 'hi' })).status, 403);
  });
  let first;
  await t('reply, edit, react, pin, forward, delete', async () => {
    first = (await bob.get(`/chats/${dm.id}/messages`)).body.messages[0];
    const rep = (await bob.post(`/chats/${dm.id}/messages`, { text: 'ответ', reply_to: first.id })).body.message;
    assert.equal(rep.reply.id, first.id);
    assert.equal((await alice.patch('/messages/' + first.id, { text: 'привет, Bob!' })).body.message.edited_at > 0, true);
    assert.equal((await bob.patch('/messages/' + first.id, { text: 'hack' })).status, 403, 'only the author edits');
    await bob.post(`/messages/${first.id}/react`, { emoji: '🔥' });
    const after = (await alice.get(`/chats/${dm.id}/messages`)).body.messages.find(m => m.id === first.id);
    assert.deepEqual(after.reactions, [{ emoji: '🔥', users: [ids.bob] }]);
    assert.equal((await alice.post(`/chats/${dm.id}/pin`, { message_id: first.id })).status, 200);
    assert.equal((await alice.get(`/chats/${dm.id}`)).body.chat.pinned.id, first.id);
    const saved = (await alice.post('/chats', { type: 'group', title: 'Test group', members: [ids.bob] })).body.chat;
    const fw = await alice.post(`/messages/${first.id}/forward`, { chat_id: saved.id });
    assert.equal(fw.body.message.forward_from, 'Alice A');
    assert.equal((await bob.del('/messages/' + first.id)).status, 403);
    assert.equal((await alice.del('/messages/' + first.id)).status, 200);
    assert.ok(!(await bob.get(`/chats/${dm.id}/messages`)).body.messages.some(m => m.id === first.id));
  });
  await t('files: upload image, send, download; non-members get nothing', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const up = await alice.call('POST', '/files?name=pixel.png', undefined, { mime: 'image/png', buf: png });
    assert.equal(up.status, 200);
    const msg = (await alice.post(`/chats/${dm.id}/messages`, { text: '', file_id: up.body.file.id })).body.message; assert.equal(msg.kind, 'image');
    const ok = await fetch(base + '/api/files/' + up.body.file.id, { headers: { cookie: bob.cookie() } }); assert.equal(ok.status, 200);
    assert.equal((await fetch(base + '/api/files/' + up.body.file.id, { headers: { cookie: carol.cookie() } })).status, 404);
    const html = await alice.call('POST', '/files?name=x.html', undefined, { mime: 'text/html', buf: Buffer.from('<script>1</script>') });
    assert.equal(html.body.file.mime, 'application/octet-stream', 'unsafe types are stored as opaque downloads');
  });
  await t('voice message is stored as voice', async () => {
    const up = await alice.call('POST', '/files?name=voice.webm', undefined, { mime: 'audio/webm;codecs=opus', buf: Buffer.from('fakeaudio') });
    const m = (await alice.post(`/chats/${dm.id}/messages`, { text: '', file_id: up.body.file.id, kind: 'voice' })).body.message;
    assert.equal(m.kind, 'voice');
  });
  await t('typing indicator is delivered over the socket', async () => {
    bobWs.events.length = 0; aliceWs.send(JSON.stringify({ t: 'typing', chat_id: dm.id })); await sleep(150);
    assert.ok(bobWs.events.some(e => e.t === 'typing'));
  });
  await t('contacts: request, accept, remove', async () => {
    assert.equal((await alice.post('/contacts/request', { user_id: ids.carol })).body.status, 'pending');
    assert.equal((await carol.get('/contacts')).body.incoming.length, 1);
    assert.equal((await carol.post(`/contacts/${ids.alice}/accept`)).status, 200);
    assert.equal((await alice.get('/contacts')).body.contacts.length, 1);
    assert.equal((await alice.del('/contacts/' + ids.carol)).status, 200);
  });
  await t('search finds users, public chats and messages', async () => {
    assert.ok((await alice.get('/users/search?q=bo')).body.users.some(u => u.username === 'bob'));
    assert.ok((await alice.get('/search/messages?q=' + encodeURIComponent('ответ'))).body.results.length >= 1);
  });
  await t('privacy: hidden last seen and contacts-only messages', async () => {
    await carol.put('/me/privacy', { last_seen: 'nobody', who_can_message: 'contacts' });
    const u = (await alice.get('/users/' + ids.carol)).body.user; assert.equal(u.last_seen, null); assert.equal(u.online, false);
    const d = (await alice.post('/chats/dm', { user_id: ids.carol })).body.chat;
    assert.equal((await alice.post(`/chats/${d.id}/messages`, { text: 'hey' })).body.error || (await alice.post(`/chats/${d.id}/messages`, { text: 'hey' })).body.code, 'contacts_only');
  });
  await t('blocking stops messages in both directions', async () => {
    await bob.post('/blocks/' + ids.alice);
    const r = await alice.post(`/chats/${dm.id}/messages`, { text: 'blocked?' }); assert.equal(r.status, 403);
    await bob.del('/blocks/' + ids.alice);
    assert.equal((await alice.post(`/chats/${dm.id}/messages`, { text: 'unblocked' })).status, 200);
  });
  let group, channel;
  await t('groups: roles and member management', async () => {
    group = (await alice.post('/chats', { type: 'group', title: 'Crew', members: [ids.bob] })).body.chat;
    assert.equal((await bob.post(`/chats/${group.id}/members`, { user_id: ids.carol })).status, 403, 'plain member cannot add');
    assert.equal((await alice.patch(`/chats/${group.id}/members/${ids.bob}`, { role: 'admin' })).status, 200);
    assert.equal((await bob.post(`/chats/${group.id}/members`, { user_id: ids.carol })).status, 200);
    assert.equal((await bob.del(`/chats/${group.id}/members/${ids.alice}`)).status, 400, 'group owner cannot be removed');
    assert.equal((await alice.del(`/chats/${group.id}/members/${ids.carol}`)).status, 200);
  });
  await t('channels: only admins post, public handle can be joined', async () => {
    channel = (await alice.post('/chats', { type: 'channel', title: 'News', handle: 'darknews' })).body.chat;
    assert.equal((await bob.post(`/chats/${channel.id}/join`)).status, 200);
    assert.equal((await bob.post(`/chats/${channel.id}/messages`, { text: 'x' })).status, 403);
    assert.equal((await alice.post(`/chats/${channel.id}/messages`, { text: 'Новости' })).status, 200);
    assert.ok((await carol.get('/chats/public?q=darknews')).body.chats.length === 1);
  });

  console.log('Owner panel and ranks');
  await t('owner can list users and view dashboard', async () => {
    assert.ok((await owner.get('/panel/dashboard')).body.users >= 4);
    assert.ok((await owner.get('/panel/users')).body.users.length >= 4);
    assert.ok((await owner.get('/panel/stats')).body.days.length === 7);
  });
  await t('owner grants ADMIN; admin has limited powers', async () => {
    assert.equal((await owner.post('/panel/users/' + ids.bob + '/rank', { rank: 'ADMIN' })).status, 200);
    assert.equal((await bob.get('/panel/users')).status, 200);
    assert.equal((await bob.get('/panel/settings')).status, 403, 'no system settings for admin');
    assert.equal((await bob.get('/panel/security-scan')).status, 403);
    assert.equal((await bob.post('/panel/users/' + ids.carol + '/rank', { rank: 'ADMIN' })).status, 403, 'admin cannot create admins');
    assert.equal((await bob.post('/panel/users/' + ids.carol + '/rank', { rank: 'OWNER2' })).status, 403);
    assert.equal((await bob.post('/panel/users/' + ids.carol + '/rank', { rank: 'VIP' })).status, 200, 'admin may give VIP');
    const ownerId = (await owner.get('/me')).body.user.id;
    assert.equal((await bob.post('/panel/users/' + ownerId + '/ban', { banned: true })).status, 403, 'cannot ban the owner');
    assert.equal((await bob.post('/panel/users/' + ownerId + '/rank', { rank: 'USER' })).status, 403);
  });
  await t('nobody can be promoted to OWNER, even by the owner', async () => {
    assert.equal((await owner.post('/panel/users/' + ids.alice + '/rank', { rank: 'OWNER' })).status, 403);
  });
  await t('ban revokes sessions and blocks login; unban restores', async () => {
    assert.equal((await bob.post('/panel/users/' + ids.alice + '/ban', { banned: true, reason: 'test' })).status, 200);
    assert.equal((await alice.get('/chats')).status, 401);
    assert.equal((await new Client('q').post('/auth/login', { username: 'alice', password: 'new-password-1' })).status, 403);
    await bob.post('/panel/users/' + ids.alice + '/ban', { banned: false });
    assert.equal((await alice.post('/auth/login', { username: 'alice', password: 'new-password-1' })).status, 200);
  });
  await t('moderator can delete messages and handle reports, nothing more', async () => {
    await owner.post('/panel/users/' + ids.carol + '/rank', { rank: 'MODERATOR' });
    const rm = (await alice.post(`/chats/${group.id}/messages`, { text: 'spam' })).body.message;
    assert.equal((await bob.post(`/messages/${rm.id}/report`, { reason: 'spam' })).status, 200);
    assert.equal((await carol.get('/panel/reports')).body.reports.length >= 1, true);
    assert.equal((await carol.del('/panel/messages/' + rm.id)).status, 200);
    assert.equal((await carol.post('/panel/users/' + ids.alice + '/ban', { banned: true })).status, 403);
    assert.equal((await carol.get('/panel/users')).status, 403);
  });

  console.log('OWNER 2, DARK CLIENT and support mode');
  const dc = new Client('darkclient'); ids.dc = (await reg(dc, 'darkdev')).user.id;
  const o2 = new Client('owner2'); ids.o2 = (await reg(o2, 'second')).user.id;
  await t('only the owner can create OWNER 2 and grant its rights', async () => {
    assert.equal((await bob.post('/panel/users/' + ids.o2 + '/rank', { rank: 'OWNER2' })).status, 403);
    assert.equal((await owner.post('/panel/users/' + ids.o2 + '/rank', { rank: 'OWNER2' })).status, 200);
    assert.equal((await o2.get('/panel/security-scan')).status, 403, 'no rights yet');
    assert.equal((await o2.post('/panel/owner2/' + ids.o2, { perms: ['dark_ai'] })).status, 403, 'cannot grant itself');
    assert.equal((await owner.post('/panel/owner2/' + ids.o2, { perms: ['security_reports', 'dark_ai', 'support_login', 'god_mode'] })).body.perms.includes('god_mode'), false);
    assert.equal((await o2.get('/panel/security-scan')).status, 200);
    assert.equal((await o2.get('/panel/settings')).status, 403, 'no system settings');
    assert.equal((await o2.post('/panel/users/' + ids.alice + '/rank', { rank: 'ADMIN' })).status, 403);
  });
  await t('DARK CLIENT rank opens the AI/security tools but not user management', async () => {
    assert.equal((await owner.post('/panel/users/' + ids.dc + '/rank', { rank: 'DARK_CLIENT' })).status, 200);
    assert.equal((await dc.get('/panel/security-scan')).status, 200);
    assert.equal((await dc.get('/panel/users')).status, 403);
    assert.equal((await dc.get('/panel/ai/status')).status, 200);
    assert.equal((await dc.post('/panel/ai', { prompt: 'check' })).status, 503, 'no API key configured: says so instead of faking an answer');
  });
  await t('support mode needs the user’s one-time code and hides all messages', async () => {
    assert.equal((await o2.post('/support/start', { username: 'alice', code: '000000' })).status, 403, 'no grant yet');
    const grant = (await alice.post('/me/support-grant')).body;
    assert.equal((await o2.post('/support/start', { username: 'alice', code: '111111' })).status, 403, 'wrong code');
    assert.equal((await dc.post('/support/start', { username: 'alice', code: grant.code })).status, 403, 'DARK CLIENT rank alone has no support right');
    assert.equal((await o2.post('/support/start', { username: 'alice', code: grant.code })).status, 200);
    const me = (await o2.get('/me')).body; assert.equal(me.user.username, 'alice'); assert.ok(me.support);
    for (const u of ['/chats', `/chats/${dm.id}/messages`, '/search/messages?q=ab', '/contacts', '/panel/dashboard']) assert.equal((await o2.get(u)).status, 403, u + ' blocked in support mode');
    assert.equal((await o2.post(`/chats/${dm.id}/messages`, { text: 'x' })).status, 403);
    assert.equal((await o2.patch('/me', { display_name: 'hacked' })).status, 403);
    assert.equal((await o2.post('/me/password', { old_password: 'a', new_password: 'bbbbbbbbb' })).status, 403, 'cannot change password');
    assert.equal((await o2.post('/me/support-grant')).status, 403);
    assert.ok((await o2.get('/me/sessions')).body.sessions.length >= 1);
    assert.equal((await o2.post('/support/start', { username: 'alice', code: grant.code })).status, 403, 'code is single use');
    assert.equal((await o2.post('/support/exit')).status, 200);
    assert.equal((await o2.get('/me')).body.user.username, 'second', 'back to own account');
  });
  await t('support mode cannot target the owner and the user sees the log', async () => {
    const g = (await owner.post('/me/support-grant')).body;
    assert.equal((await o2.post('/support/start', { username: 'boss', code: g.code })).status, 403);
    const log = (await alice.get('/me/security-log')).body.log;
    assert.ok(log.some(l => l.action === 'support.session_start'));
  });
  await t('every special action is in the audit log', async () => {
    const logs = (await owner.get('/panel/logs')).body.logs.map(l => l.action);
    for (const a of ['owner.setup', 'rank.set', 'owner2.perms', 'support.session_start', 'support.start_denied', 'user.ban', 'message.moderated']) assert.ok(logs.includes(a), 'missing ' + a);
  });
  await t('security scan detects a rank forged straight in the database', async () => {
    let scan = (await owner.get('/panel/security-scan')).body;
    assert.equal(scan.items.find(i => i.title === 'Целостность рангов').status, 'green');
    await db.run("UPDATE users SET rank='ADMIN' WHERE username='alice'");
    scan = (await owner.get('/panel/security-scan')).body;
    assert.equal(scan.items.find(i => i.title === 'Целостность рангов').status, 'red');
    await db.run("UPDATE users SET rank='USER' WHERE username='alice'");
  });
  await t('owner settings: close registration, announce, publish update', async () => {
    assert.equal((await owner.put('/panel/settings', { registration_open: false, announcement: 'Тест' })).status, 200);
    assert.equal((await anon.post('/auth/register', { username: 'late', password: 'password-late' })).status, 403);
    assert.equal((await owner.post('/panel/updates', { version: '0.2.0', notes: 'Первая тестовая версия' })).status, 200);
    assert.equal((await anon.get('/config')).body.latest_update.version, '0.2.0');
    await owner.put('/panel/settings', { registration_open: true });
  });
  await t('password change keeps this session, drops others', async () => {
    const other = new Client('o'); await other.post('/auth/login', { username: 'bob', password: 'password-bob' });
    assert.equal((await bob.post('/me/password', { old_password: 'password-bob', new_password: 'another-pass-1' })).status, 200);
    assert.equal((await other.get('/me')).status, 401); assert.equal((await bob.get('/me')).status, 200);
  });
  await t('logout ends the session', async () => { assert.equal((await carol.post('/auth/logout')).status, 200); assert.equal((await carol.get('/me')).status, 401); });
  await t('session token is stored hashed, passwords are never stored in plain text', async () => {
    for (const tok of [alice.jar.dm_at, alice.jar.dm_rt]) {
      assert.ok(tok);
      assert.equal((await db.get('SELECT COUNT(*) n FROM sessions WHERE access_hash=? OR refresh_hash=?', [tok, tok])).n, 0);
    }
    const row = await db.get("SELECT pass_hash FROM users WHERE username='alice'");
    assert.ok(!JSON.stringify(row).includes('new-password-1') && row.pass_hash.length === 128);
  });

  console.log('Tokens, refresh, health, delivery');
  await t('health check reports the database', async () => {
    const r = await anon.get('/health'); assert.equal(r.status, 200); assert.equal(r.body.db, true);
  });
  await t('CORS allows only listed origins', async () => {
    const ok = await fetch(base + '/api/health', { headers: { origin: 'https://localhost' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://localhost');
    const bad = await fetch(base + '/api/health', { headers: { origin: 'https://evil.example' } });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
  });
  const nat = async (method, url, body, token) => {
    const r = await fetch(base + '/api' + url, { method, headers: Object.assign({ 'x-dm': '1', 'x-dm-client': 'native', 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch (e) {} return { status: r.status, body: j, headers: r.headers };
  };
  let T;
  await reg(new Client('nina'), 'nina');
  await t('native login returns tokens in JSON and sets no cookies', async () => {
    const r = await nat('POST', '/auth/login', { username: 'nina', password: 'password-nina', device: 'Pixel test' });
    assert.equal(r.status, 200); T = r.body.tokens; assert.ok(T.access_token && T.refresh_token);
    assert.equal(r.headers.getSetCookie().length, 0);
    assert.equal((await nat('GET', '/me', null, T.access_token)).status, 200);
    assert.equal((await nat('GET', '/me', null, 'garbage')).status, 401);
  });
  await t('refresh rotates tokens, the old access token dies, the new one works', async () => {
    const r = await nat('POST', '/auth/refresh', { refresh_token: T.refresh_token });
    assert.equal(r.status, 200); const N = r.body.tokens;
    assert.notEqual(N.refresh_token, T.refresh_token);
    assert.equal((await nat('GET', '/me', null, T.access_token)).status, 401);
    assert.equal((await nat('GET', '/me', null, N.access_token)).status, 200);
    T = { old: T, ...N };
  });
  await t('immediate reuse of the old refresh token is a race (409), a late reuse closes the session', async () => {
    assert.equal((await nat('POST', '/auth/refresh', { refresh_token: T.old.refresh_token })).status, 409);
    assert.equal((await nat('GET', '/me', null, T.access_token)).status, 200, 'race does not kill the session');
    await sleep(1700);
    assert.equal((await nat('POST', '/auth/refresh', { refresh_token: T.old.refresh_token })).status, 401);
    assert.equal((await nat('GET', '/me', null, T.access_token)).status, 401, 'theft detected, session closed');
    assert.equal((await nat('POST', '/auth/refresh', { refresh_token: T.refresh_token })).status, 401);
  });
  await t('expired access token is refused but the refresh token still works', async () => {
    const l = await nat('POST', '/auth/login', { username: 'nina', password: 'password-nina' });
    await db.run('UPDATE sessions SET access_expires_at=1 WHERE access_hash=?', [require('../perms').sha256(l.body.tokens.access_token)]);
    assert.equal((await nat('GET', '/me', null, l.body.tokens.access_token)).status, 401);
    const r = await nat('POST', '/auth/refresh', { refresh_token: l.body.tokens.refresh_token });
    assert.equal(r.status, 200); assert.equal((await nat('GET', '/me', null, r.body.tokens.access_token)).status, 200);
  });
  await t('browser refresh uses the HttpOnly cookie', async () => {
    const b2 = new Client('b2'); await b2.post('/auth/login', { username: 'nina', password: 'password-nina' });
    const before = b2.jar.dm_rt; assert.equal((await b2.post('/auth/refresh')).status, 200);
    assert.notEqual(b2.jar.dm_rt, before); assert.equal((await b2.get('/me')).status, 200);
  });
  await t('ws ticket is single use and bad tickets are refused', async () => {
    const tk = (await alice.post('/auth/ws-ticket')).body.ticket;
    const open = (q) => new Promise((res) => { const w = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${q}`, { headers: { origin: base } }); w.on('open', () => { w.close(); res(true); }); w.on('error', () => res(false)); w.on('unexpected-response', () => res(false)); });
    assert.equal(await open(tk), true); assert.equal(await open(tk), false); assert.equal(await open('nope'), false);
  });
  await t('delivered status: online recipient gets it at once, offline one on connect', async () => {
    const c = (await alice.get('/chats')).body.chats.find(x => x.type === 'dm' && x.peer && x.peer.username === 'bob');
    const w = await alice.ws();
    const m = (await bob.post(`/chats/${c.id}/messages`, { text: 'delivery probe' })).body.message;
    await sleep(300);
    const ch = (await bob.get('/chats')).body.chats.find(x => x.id === c.id);
    assert.ok(ch.peer_delivered >= m.id, 'peer_delivered ' + ch.peer_delivered);
    w.close();
  });
  await t('malformed ids do not crash the server', async () => {
    for (const u of ['/chats/abc/messages', '/chats/99999999999999999999/messages', '/users/x/avatar', '/files/..%2f..']) assert.ok([400, 403, 404].includes((await alice.get(u)).status), u);
    assert.equal((await alice.get('/health')).status, 200);
  });

  console.log('DARK coins, gifts, market');
  const gina = new Client('gina'), hal = new Client('hal'), ivy = new Client('ivy');
  const G = {};
  const bal = async (c) => (await c.get('/wallet')).body.coins;
  const typeBySlug = async (c, slug) => (await c.get('/gifts/types')).body.types.find((x) => x.slug === slug);
  await t('new account gets 10 DARK coins and a ledger line', async () => {
    resetLimits();    // the per-address registration limit was used up by the accounts above
    G.gina = (await reg(gina, 'gina')).user.id; G.hal = (await reg(hal, 'hal')).user.id; G.ivy = (await reg(ivy, 'ivy')).user.id;
    const w = (await gina.get('/wallet')).body;
    assert.equal(w.coins, 10); assert.equal(w.ledger[0].reason, 'welcome'); assert.equal(w.daily.can_claim, true);
  });
  await t('daily bonus: +1 once per day, a second claim is refused, the next day works', async () => {
    assert.equal((await gina.post('/wallet/daily')).body.coins, 11);
    const again = await gina.post('/wallet/daily'); assert.equal(again.status, 409); assert.equal(again.body.error, 'already_claimed');
    assert.equal((await gina.get('/wallet')).body.daily.can_claim, false);
    await db.run('UPDATE users SET last_daily_day=last_daily_day-1 WHERE id=?', [G.gina]);    // "tomorrow"
    assert.equal((await gina.post('/wallet/daily')).body.coins, 12);
  });
  await t('parallel daily requests pay out only once', async () => {
    const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => hal.post('/wallet/daily')));
    assert.equal(rs.filter((r) => r.status === 200).length, 1); assert.equal(await bal(hal), 11);
  });
  await t('coins can not be edited from the client or bought', async () => {
    await hal.patch('/me', { coins: 99999 }); await hal.post('/wallet', { coins: 99999 });
    assert.equal(await bal(hal), 11);
    assert.ok([403, 404, 405].includes((await hal.post('/wallet/add', { amount: 5 })).status));
  });
  await t('buying for yourself: price is taken, the item appears in the collection', async () => {
    const spark = await typeBySlug(gina, 'spark');
    const r = await gina.post('/gifts/buy', { type_id: spark.id });
    assert.equal(r.status, 200); assert.equal(r.body.coins, 12 - spark.price); assert.equal(r.body.gift.serial_no, 1); assert.equal(r.body.gift.owner.id, G.gina);
    G.ownSpark = r.body.gift.id;
    assert.equal((await gina.get('/gifts/mine')).body.gifts.length, 1);
  });
  await t('not enough coins: refused, nothing is taken, no item is created', async () => {
    const crown = await typeBySlug(hal, 'crown'); const before = await bal(hal);
    const r = await hal.post('/gifts/buy', { type_id: crown.id });
    assert.equal(r.status, 402); assert.equal(r.body.error, 'not_enough_coins'); assert.equal(await bal(hal), before);
    assert.equal((await typeBySlug(hal, 'crown')).minted, 0, 'the counter was rolled back');
  });
  await t('sending a gift: it lands in the chat, the receiver owns it and is notified live', async () => {
    const wh = await hal.ws();
    const spark = await typeBySlug(gina, 'spark');
    const r = await gina.post('/gifts/buy', { type_id: spark.id, to_user_id: G.hal, note: 'держи' });
    assert.equal(r.status, 200); G.toHal = r.body.gift.id;
    await sleep(300);
    const ev = wh.events.find((e) => e.t === 'message' && e.message.kind === 'gift');
    assert.ok(ev, 'receiver got the gift message'); assert.equal(ev.message.gift.id, G.toHal); assert.equal(ev.message.gift.from.id, G.gina); assert.equal(ev.message.text, 'держи');
    assert.equal((await hal.get('/gifts/mine')).body.gifts[0].id, G.toHal);
    wh.close();
  });
  await t('a gift message can not be forged, edited or forwarded', async () => {
    const chat = (await gina.post('/chats/dm', { user_id: G.hal })).body.chat;
    const forged = await gina.post(`/chats/${chat.id}/messages`, { text: 'fake', kind: 'gift', gift_id: G.toHal, sys_kind: 'call' });
    assert.equal(forged.body.message.kind, 'text'); assert.equal(forged.body.message.gift, null);
    const gm = (await gina.get(`/chats/${chat.id}/messages`)).body.messages.find((m) => m.kind === 'gift');
    assert.equal((await gina.patch('/messages/' + gm.id, { text: 'x' })).status, 400);
    assert.equal((await gina.post('/messages/' + gm.id + '/forward', { chat_id: chat.id })).status, 400);
  });
  await t('upgrade: only the owner, once, random attributes are rolled by the server', async () => {
    await db.run('UPDATE users SET coins=100 WHERE id IN (?,?,?)', [G.gina, G.hal, G.ivy]);
    const before = await bal(hal);
    assert.equal((await gina.post(`/gifts/${G.toHal}/upgrade`)).status, 404, 'the sender no longer owns it');
    const r = await hal.post(`/gifts/${G.toHal}/upgrade`);
    assert.equal(r.status, 200); assert.equal(r.body.gift.upgraded, true);
    const a = r.body.gift.attrs; assert.ok(a.model.name && a.backdrop.name && a.symbol.name && ['common', 'rare', 'epic', 'legendary'].includes(a.tier));
    assert.equal(r.body.coins, before - r.body.gift.type.upgrade_price);
    assert.equal((await hal.post(`/gifts/${G.toHal}/upgrade`)).status, 409);
    assert.ok(r.body.gift.history.some((h) => h.kind === 'upgrade'));
  });
  await t('limited supply: the last copies are sold exactly once even under parallel purchases', async () => {
    const mk = await owner.post('/gift-types', { slug: 'rare_test', name: 'Тест', shape: 'orb', hue: 200, price: 1, upgrade_price: 1, supply: 2 });
    assert.equal(mk.status, 200);
    await db.run('UPDATE users SET coins=100 WHERE id IN (?,?,?)', [G.gina, G.hal, G.ivy]);
    const id = mk.body.type.id;
    const rs = await Promise.all([gina, hal, ivy, gina, hal, ivy].map((c) => c.post('/gifts/buy', { type_id: id })));
    const ok = rs.filter((r) => r.status === 200), bad = rs.filter((r) => r.status !== 200);
    assert.equal(ok.length, 2); assert.ok(bad.every((r) => r.body.error === 'sold_out'));
    assert.deepEqual(ok.map((r) => r.body.gift.serial_no).sort(), [1, 2]);
    const t2 = await typeBySlug(gina, 'rare_test'); assert.equal(t2.left, 0);
    // buyers of failed purchases were not charged
    const paid = (await db.get("SELECT COUNT(*) n FROM coin_ledger WHERE reason='gift_buy' AND ref LIKE 'rare_test#%'")).n; assert.equal(paid, 2);
  });
  await t('only the OWNER manages the catalogue; price changes and the supply floor are enforced', async () => {
    const spark = await typeBySlug(gina, 'spark');
    assert.equal((await gina.post('/gift-types', { slug: 'x1', name: 'x', shape: 'bolt', price: 1, upgrade_price: 1 })).status, 403);
    assert.equal((await gina.patch('/gift-types/' + spark.id, { price: 1 })).status, 403);
    assert.equal((await owner.post('/gift-types', { slug: 'BAD slug', name: 'x', shape: 'bolt', price: 1, upgrade_price: 1 })).status, 400);
    assert.equal((await owner.post('/gift-types', { slug: 'spark', name: 'x', shape: 'bolt', price: 1, upgrade_price: 1 })).status, 409);
    assert.equal((await owner.patch('/gift-types/' + spark.id, { price: 4 })).body.type.price, 4);
    assert.equal((await owner.patch('/gift-types/' + spark.id, { supply: 1 })).status, 400, 'supply below what is already minted');
    assert.equal((await owner.patch('/gift-types/' + spark.id, { price: 3 })).body.type.price, 3);
    assert.ok((await owner.get('/panel/logs')).body.logs.some((l) => l.action === 'gifts.type_update'));
  });
  await t('market: only upgraded items are listed, price is protected, fee is taken, one buyer wins', async () => {
    assert.equal((await gina.post(`/gifts/${G.ownSpark}/list`, { price: 10 })).status, 409, 'not upgraded');
    assert.equal((await hal.post(`/gifts/${G.toHal}/list`, { price: 0 })).status, 400);
    assert.equal((await hal.post(`/gifts/${G.toHal}/list`, { price: 20 })).status, 200);
    assert.equal((await hal.post(`/gifts/${G.toHal}/transfer`, { to_user_id: G.ivy })).status, 409, 'listed items can not be sent');
    assert.ok((await gina.get('/gifts/market')).body.gifts.some((g) => g.id === G.toHal));
    assert.equal((await hal.post(`/gifts/${G.toHal}/market-buy`, { expected_price: 20 })).status, 400, 'own item');
    assert.equal((await gina.post(`/gifts/${G.toHal}/market-buy`, { expected_price: 5 })).status, 409, 'price changed');
    await db.run('UPDATE users SET coins=100 WHERE id IN (?,?,?)', [G.gina, G.hal, G.ivy]);
    const rs = await Promise.all([gina, ivy].map((c) => c.post(`/gifts/${G.toHal}/market-buy`, { expected_price: 20 })));
    assert.equal(rs.filter((r) => r.status === 200).length, 1); assert.ok(rs.some((r) => r.body.error === 'not_for_sale'));
    assert.equal(await bal(hal), 119, '20 minus 5% fee');
    const winner = rs.find((r) => r.status === 200); assert.equal(winner.body.gift.list_price, null);
    assert.equal((await db.get('SELECT owner_id FROM gifts WHERE id=?', [G.toHal])).owner_id, winner.body.gift.owner.id);
    assert.ok(winner.body.gift.history.some((h) => h.kind === 'sale' && h.price === 20));
  });
  await t('blocked and contacts-only people can not receive gifts', async () => {
    const spark = await typeBySlug(gina, 'spark'); await db.run('UPDATE users SET coins=100 WHERE id=?', [G.gina]);
    await hal.post('/blocks/' + G.gina);
    const r = await gina.post('/gifts/buy', { type_id: spark.id, to_user_id: G.hal }); assert.equal(r.status, 403); assert.equal(r.body.error, 'blocked');
    await hal.del('/blocks/' + G.gina);
    await ivy.put('/me/privacy', { who_can_message: 'contacts' });
    assert.equal((await gina.post('/gifts/buy', { type_id: spark.id, to_user_id: G.ivy })).body.error, 'contacts_only');
    await ivy.put('/me/privacy', { who_can_message: 'all' });
  });
  await t('profile shows only the items its owner chose to show; private ones stay private', async () => {
    const mine = (await gina.get('/gifts/mine')).body.gifts; assert.ok(mine.length >= 1);
    const g = mine[0];
    assert.ok((await hal.get('/users/' + G.gina + '/gifts')).body.gifts.some((x) => x.id === g.id));
    await gina.patch('/gifts/' + g.id, { show_in_profile: false });
    assert.ok(!(await hal.get('/users/' + G.gina + '/gifts')).body.gifts.some((x) => x.id === g.id));
    assert.equal((await hal.get('/gifts/' + g.id)).status, 404);
  });
  await t('ledger adds up: every balance equals the sum of its ledger lines and never goes below zero', async () => {
    const rows = await db.all("SELECT u.id, u.username, u.coins, COALESCE(SUM(l.delta),0) s, (SELECT balance_after FROM coin_ledger WHERE user_id=u.id ORDER BY id DESC LIMIT 1) last FROM users u LEFT JOIN coin_ledger l ON l.user_id=u.id GROUP BY u.id");
    // the test resets balances with SQL to get spending money, so only users that were never reset must match exactly
    for (const r of rows) assert.ok(r.coins >= 0, r.username);
    const clean = (await db.all("SELECT id FROM users WHERE username IN ('alice','bob','carol')")).map((r) => r.id);
    for (const r of rows.filter((x) => clean.includes(x.id))) assert.equal(r.coins, r.s, r.username);
  });

  console.log('Voice and video calls (signalling)');
  const wsOf = async (c) => c.ws();
  const waitFor = async (w, pred, ms = 2500) => { const t0 = Date.now(); for (;;) { const e = w.events.find(pred); if (e) return e; if (Date.now() - t0 > ms) throw new Error('timeout waiting for event; got ' + JSON.stringify(w.events.slice(-4))); await sleep(25); } };
  const cm = (op, extra) => Object.assign({ t: 'call', op }, extra);
  const call = (w, op, extra) => w.send(JSON.stringify(cm(op, extra)));
  const dmChat = async (c, uid) => (await c.post('/chats/dm', { user_id: uid })).body.chat.id;
  const C = {};
  await t('ICE servers: STUN by default, TURN credentials only when configured, never a secret in the response', async () => {
    const r = await gina.get('/calls/ice'); assert.equal(r.status, 200); assert.ok(r.body.iceServers[0].urls[0].startsWith('stun:')); assert.equal(r.body.relay, false);
    process.env.TURN_URLS = 'turn:turn.example.test:3478'; process.env.TURN_SECRET = 'super-secret-value';
    const r2 = await gina.get('/calls/ice'); const turn = r2.body.iceServers[1];
    assert.ok(turn.username.includes(':' + G.gina) && turn.credential && r2.body.relay === true);
    assert.ok(!JSON.stringify(r2.body).includes('super-secret-value'));
    delete process.env.TURN_URLS; delete process.env.TURN_SECRET;
    assert.equal((await anon.get('/calls/ice')).status, 401);
  });
  await t('call: ring, accept, relay of offer/answer/ICE in both directions, end, history line in the chat', async () => {
    C.chat = await dmChat(gina, G.hal);
    const wg = await wsOf(gina), wh = await wsOf(hal);
    call(wg, 'invite', { chat_id: C.chat, video: true });
    const ring = await waitFor(wg, (e) => e.t === 'call' && e.op === 'ringing'); C.id = ring.call_id;
    const inc = await waitFor(wh, (e) => e.t === 'call' && e.op === 'incoming');
    assert.equal(inc.from.id, G.gina); assert.equal(inc.video, true); assert.equal(inc.call_id, C.id);
    call(wh, 'accept', { call_id: C.id });
    await waitFor(wg, (e) => e.op === 'accepted');
    call(wg, 'signal', { call_id: C.id, data: { sdp: { type: 'offer', sdp: 'v=0 offer' } } });
    assert.equal((await waitFor(wh, (e) => e.op === 'signal' && e.data.sdp)).data.sdp.type, 'offer');
    call(wh, 'signal', { call_id: C.id, data: { sdp: { type: 'answer', sdp: 'v=0 answer' } } });
    assert.equal((await waitFor(wg, (e) => e.op === 'signal' && e.data.sdp)).data.sdp.type, 'answer');
    call(wg, 'signal', { call_id: C.id, data: { candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 } } });
    await waitFor(wh, (e) => e.op === 'signal' && e.data.candidate);
    call(wg, 'signal', { call_id: C.id, data: { evil: '<script>' } });                       // unknown payloads are dropped
    call(wh, 'signal', { call_id: C.id, data: { sdp: { type: 'rollback', sdp: 'x' } } });
    await sleep(1100);
    call(wh, 'end', { call_id: C.id });
    const end = await waitFor(wg, (e) => e.op === 'ended'); assert.equal(end.reason, 'completed'); assert.ok(end.duration >= 1);
    await waitFor(wh, (e) => e.op === 'ended');
    assert.ok(!wg.events.some((e) => e.op === 'signal' && e.data.evil) && !wg.events.some((e) => e.op === 'signal' && e.data.sdp && e.data.sdp.type === 'rollback'));
    const msgs = (await gina.get(`/chats/${C.chat}/messages`)).body.messages; const cmsg = msgs.filter((m) => m.kind === 'call').pop();
    assert.ok(cmsg && /^completed\|\d+\|1$/.test(cmsg.text));
    const row = await db.get('SELECT state,end_reason,answered_at FROM calls WHERE id=?', [C.id]); assert.equal(row.state, 'ended'); assert.ok(row.answered_at);
    wg.close(); wh.close();
  });
  await t('a stranger can not join, hear, signal or end somebody else’s call', async () => {
    const wg = await wsOf(gina), wh = await wsOf(hal), wi = await wsOf(ivy);
    call(wg, 'invite', { chat_id: C.chat }); const id = (await waitFor(wg, (e) => e.op === 'ringing')).call_id; await waitFor(wh, (e) => e.op === 'incoming');
    call(wi, 'accept', { call_id: id }); call(wi, 'end', { call_id: id }); call(wi, 'signal', { call_id: id, data: { sdp: { type: 'offer', sdp: 'x' } } });
    assert.equal((await waitFor(wi, (e) => e.op === 'error')).code, 'no_such_call');
    await sleep(150); assert.ok(!wg.events.some((e) => e.op === 'ended'), 'call still ringing'); assert.ok(!wh.events.some((e) => e.op === 'signal'));
    call(wg, 'accept', { call_id: id });                                                     // the caller can not accept their own call
    assert.equal((await waitFor(wg, (e) => e.op === 'error')).code, 'bad_state');
    call(wh, 'decline', { call_id: id }); assert.equal((await waitFor(wg, (e) => e.op === 'ended')).reason, 'declined');
    // joining a call in a chat you are not a member of
    call(wi, 'invite', { chat_id: C.chat }); assert.equal((await waitFor(wi, (e) => e.op === 'error' && e.code === 'not_member')).code, 'not_member');
    wg.close(); wh.close(); wi.close();
  });
  await t('caller can cancel; callee offline gets a missed-call line; busy line is reported', async () => {
    await sleep(300);                                                                         // the previous test's sockets finish closing
    const wg = await wsOf(gina);
    call(wg, 'invite', { chat_id: C.chat });                                                  // hal is offline
    assert.equal((await waitFor(wg, (e) => e.op === 'ended')).reason, 'offline');
    assert.ok((await hal.get(`/chats/${C.chat}/messages`)).body.messages.some((m) => m.kind === 'call' && m.text.startsWith('offline|')), 'the callee sees what they missed');
    const wh = await wsOf(hal), wi = await wsOf(ivy);
    call(wi, 'invite', { chat_id: await dmChat(ivy, G.hal) }); await waitFor(wh, (e) => e.op === 'incoming');
    call(wg, 'invite', { chat_id: C.chat }); assert.equal((await waitFor(wg, (e) => e.op === 'ended' && e.reason === 'busy')).reason, 'busy');
    const ring = wi.events.find((e) => e.op === 'ringing'); call(wi, 'cancel', { call_id: ring.call_id });
    assert.equal((await waitFor(wh, (e) => e.op === 'ended' && e.call_id === ring.call_id)).reason, 'cancelled');
    wg.close(); wh.close(); wi.close();
  });
  await t('unanswered calls end as missed after the ring time', async () => {
    process.env.CALL_RING_MS = '400';
    const wg = await wsOf(gina), wh = await wsOf(hal);
    call(wg, 'invite', { chat_id: C.chat }); await waitFor(wh, (e) => e.op === 'incoming');
    assert.equal((await waitFor(wg, (e) => e.op === 'ended')).reason, 'missed');
    delete process.env.CALL_RING_MS; wg.close(); wh.close();
  });
  await t('two devices ring; the one that answers wins and the other stops', async () => {
    const wg = await wsOf(gina), h1 = await wsOf(hal), h2 = await wsOf(hal);
    call(wg, 'invite', { chat_id: C.chat }); const a = await waitFor(h1, (e) => e.op === 'incoming'); await waitFor(h2, (e) => e.op === 'incoming');
    call(h1, 'accept', { call_id: a.call_id }); await waitFor(h2, (e) => e.op === 'taken');
    call(h2, 'signal', { call_id: a.call_id, data: { sdp: { type: 'answer', sdp: 'x' } } });        // the second device is not part of the call
    await sleep(150); assert.ok(!wg.events.some((e) => e.op === 'signal'));
    h1.close();                                                                                       // the answering device drops: the call fails
    assert.equal((await waitFor(wg, (e) => e.op === 'ended')).reason, 'failed');
    wg.close(); h2.close();
  });
  await t('blocked and contacts-only people, wrong chats and bad ids can not be called', async () => {
    const wg = await wsOf(gina), wh = await wsOf(hal);
    await hal.post('/blocks/' + G.gina);
    call(wg, 'invite', { chat_id: C.chat }); assert.equal((await waitFor(wg, (e) => e.op === 'error')).code, 'blocked'); await hal.del('/blocks/' + G.gina);
    wg.events.length = 0; await hal.put('/me/privacy', { who_can_message: 'contacts' });
    call(wg, 'invite', { chat_id: C.chat }); assert.equal((await waitFor(wg, (e) => e.op === 'error')).code, 'contacts_only'); await hal.put('/me/privacy', { who_can_message: 'all' });
    wg.events.length = 0; call(wg, 'invite', { chat_id: 999999 }); assert.equal((await waitFor(wg, (e) => e.op === 'error')).code, 'not_member');
    wg.events.length = 0; call(wg, 'invite', { chat_id: 'abc' }); assert.equal((await waitFor(wg, (e) => e.op === 'error')).code, 'bad_request');
    wg.close(); wh.close();
  });
  await t('invites are rate limited', async () => {
    const wi = await wsOf(ivy); const chat = await dmChat(ivy, G.gina);
    for (let i = 0; i < 14; i++) call(wi, 'invite', { chat_id: chat });
    await waitFor(wi, (e) => e.op === 'error' && e.code === 'rate_limited'); wi.close();
  });

  console.log('Push notifications (Firebase mock)');
  const http = require('http'), cryptoM = require('crypto');
  const pushLog = []; let fcmMode = 'ok';
  const mock = http.createServer((rq, rs) => {
    let b = ''; rq.on('data', (d) => { b += d; });
    rq.on('end', () => {
      if (rq.url === '/token') {
        const p = new URLSearchParams(b); const [h, c, sig] = String(p.get('assertion')).split('.');
        const okSig = cryptoM.verify('RSA-SHA256', Buffer.from(h + '.' + c), pushKeys.publicKey, Buffer.from(sig, 'base64url'));
        const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
        pushLog.push({ oauth: okSig && claims.iss === 'push@test.iam' && /firebase.messaging/.test(claims.scope) });
        rs.setHeader('content-type', 'application/json'); return rs.end(JSON.stringify({ access_token: 'mock-access', expires_in: 3600 }));
      }
      const m = JSON.parse(b).message; pushLog.push({ auth: rq.headers.authorization, url: rq.url, msg: m });
      rs.setHeader('content-type', 'application/json');
      if (fcmMode === 'dead') { rs.statusCode = 404; return rs.end(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'unregistered' } })); }
      rs.end(JSON.stringify({ name: 'projects/p/messages/1' }));
    });
  });
  await new Promise((ok) => mock.listen(0, '127.0.0.1', ok));
  const pushKeys = cryptoM.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = pushKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  await t('push is off without a key and the status says so; tokens are validated', async () => {
    assert.equal((await gina.get('/push/status')).body.enabled, false);
    assert.equal((await gina.post('/push/register', { token: 'short' })).status, 400);
    assert.equal((await new Client('anon-push').post('/push/register', { token: 'x'.repeat(40) })).status, 401);
  });
  process.env.FCM_OAUTH_URL = 'http://127.0.0.1:' + mock.address().port + '/token';
  process.env.FCM_API_BASE = 'http://127.0.0.1:' + mock.address().port;
  process.env.FIREBASE_SERVICE_ACCOUNT_B64 = Buffer.from(JSON.stringify({ client_email: 'push@test.iam', private_key: keyPem, project_id: 'dark-test' })).toString('base64');
  const TOK = 'fcm-token-' + 'a'.repeat(60), TOK2 = 'fcm-token-' + 'b'.repeat(60);
  await t('an offline user with a registered device gets a push without the message text', async () => {
    assert.equal((await hal.get('/push/status')).body.enabled, true);
    assert.equal((await hal.post('/push/register', { token: TOK })).status, 200);
    pushLog.length = 0;
    await gina.post('/chats/' + C.chat + '/messages', { text: 'секретный текст сообщения' });
    for (let i = 0; i < 40 && !pushLog.some((x) => x.msg); i++) await sleep(50);
    const sent = pushLog.find((x) => x.msg); assert.ok(sent, 'a push was sent');
    assert.equal(sent.msg.token, TOK); assert.equal(sent.auth, 'Bearer mock-access'); assert.equal(sent.url, '/v1/projects/dark-test/messages:send');
    assert.equal(sent.msg.notification.body, 'Новое сообщение'); assert.ok(!JSON.stringify(sent.msg).includes('секретный'), 'text must not leave the server');
    assert.equal(sent.msg.data.chat_id, String(C.chat)); assert.ok(pushLog.find((x) => x.oauth === true), 'the OAuth assertion is signed with the service key');
  });
  await t('no push while the user has an open connection', async () => {
    const wh = await wsOf(hal); pushLog.length = 0;
    await gina.post('/chats/' + C.chat + '/messages', { text: 'ты онлайн' }); await sleep(300);
    assert.ok(!pushLog.some((x) => x.msg)); wh.close(); await sleep(100);
  });
  await t('a missed call sends a push; a dead token is deleted after FCM refuses it', async () => {
    const wg = await wsOf(gina); pushLog.length = 0; call(wg, 'invite', { chat_id: C.chat });
    for (let i = 0; i < 40 && !pushLog.some((x) => x.msg); i++) await sleep(50);
    assert.equal(pushLog.find((x) => x.msg).msg.notification.body, 'Пропущенный звонок'); wg.close();
    fcmMode = 'dead'; await gina.post('/chats/' + C.chat + '/messages', { text: 'ещё' });
    for (let i = 0; i < 40 && (await db.get('SELECT 1 FROM push_tokens WHERE token=?', [TOK])); i++) await sleep(50);
    assert.equal(await db.get('SELECT 1 FROM push_tokens WHERE token=?', [TOK]), undefined); fcmMode = 'ok';
  });
  await t('logout ends push for that device (a revoked session gets nothing)', async () => {
    const dev = new Client('hal-dev'); await dev.post('/auth/login', { username: 'hal', password: 'password-hal' });
    await dev.post('/push/register', { token: TOK2 }); pushLog.length = 0;
    await dev.post('/auth/logout'); await gina.post('/chats/' + C.chat + '/messages', { text: 'после выхода' }); await sleep(400);
    assert.ok(!pushLog.some((x) => x.msg), 'revoked session gets nothing');
    await db.run('DELETE FROM push_tokens');
  });
  mock.close();

  console.log(`\n${passed} passed${process.exitCode ? ', FAILURES above' : ''}`);
  await sleep(300);
  aliceWs.close(); bobWs.close(); server.close(); await close().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 200);
})();
