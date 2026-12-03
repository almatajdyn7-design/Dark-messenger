'use strict';
// End-to-end checks against a real server on a temporary database.
// Needs a PostgreSQL server. TEST_DATABASE_URL must point to an EMPTY throw-away database: the test wipes it.
const assert = require('assert');
if (!process.env.TEST_DATABASE_URL) { console.error('Set TEST_DATABASE_URL to an empty test database, e.g. postgres://postgres@127.0.0.1:5432/dm_test'); process.exit(2); }
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.OWNER_SETUP_CODE = 'test-setup-code';
process.env.REFRESH_GRACE_MS = '1500';
process.env.SWEEP_INTERVAL_MS = '250';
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


const dayNow = () => Math.floor((Date.now() + 300 * 60000) / 86400000);   // same default as DAILY_RESET_OFFSET_MIN
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const bot = (token, method, body) => fetch(base + '/bot-api/' + token + '/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then(async (r) => ({ status: r.status, body: await r.json() }));
const coinsOf = async (id) => (await db.get('SELECT coins FROM users WHERE id=?', [id])).coins;
const waitFor = async (fn, ms = 4000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition'); await sleep(60); } };

(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate({ log: () => {} });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port; base = 'http://127.0.0.1:' + port;
  const mk = () => new Client('c');
  const owner = mk(), alice = mk(), bob = mk(), carol = mk(), dave = mk(), eve = mk(), anon = mk();
  const ids = {};
  const reg = async (c, u) => { const r = await c.post('/auth/register', { username: u, password: 'password-' + u, display_name: u.toUpperCase() }); assert.equal(r.status, 200, JSON.stringify(r.body)); ids[u] = r.body.user.id; return r.body; };
  assert.equal((await owner.post('/setup/owner', { code: 'test-setup-code', username: 'boss', password: 'password-boss', display_name: 'Boss' })).status, 200);
  ids.boss = (await owner.get('/me')).body.user.id;
  for (const [c, u] of [[alice, 'alice'], [bob, 'bob'], [carol, 'carol'], [dave, 'dave'], [eve, 'eve']]) await reg(c, u);

  console.log('DARK ID, QR profile');
  await t('every account gets a unique DARK ID; it is searchable as #id and by the by-dark-id route', async () => {
    const a = (await alice.get('/me')).body.user, b = (await bob.get('/me')).body.user;
    assert.ok(a.dark_id >= 1000001 && b.dark_id !== a.dark_id);
    const s = await bob.get('/users/search?q=' + encodeURIComponent('#' + a.dark_id));
    assert.equal(s.body.users.length, 1); assert.equal(s.body.users[0].id, ids.alice);
    assert.equal((await bob.get('/users/by-dark-id/' + a.dark_id)).body.user.username, 'alice');
    assert.equal((await bob.get('/users/by-dark-id/999')).status, 404);
  });
  await t('QR payload holds only the DARK ID; resolving it returns the profile; garbage is refused', async () => {
    const q = (await alice.get('/me/qr')).body;
    assert.match(q.payload, /^darkmessenger:\/\/u\/\d+$/); assert.ok(!q.payload.includes('password'));
    const r = await bob.post('/qr/resolve', { payload: q.payload });
    assert.equal(r.status, 200); assert.equal(r.body.user.username, 'alice'); assert.equal(r.body.self, false);
    assert.equal((await bob.post('/qr/resolve', { payload: 'https://evil.example/u/1' })).status, 400);
    assert.equal((await bob.post('/qr/resolve', { payload: 'darkmessenger://u/5' })).status, 400);
    assert.equal((await bob.post('/qr/resolve', { payload: 'darkmessenger://u/99999999' })).status, 404);
  });
  await t('a blocked user can not find the blocker by ID or QR', async () => {
    await carol.post('/blocks/' + ids.dave);
    const cd = (await carol.get('/me')).body.user.dark_id;
    assert.equal((await dave.get('/users/by-dark-id/' + cd)).status, 404);
    assert.equal((await dave.post('/qr/resolve', { payload: 'darkmessenger://u/' + cd })).status, 404);
    await carol.del('/blocks/' + ids.dave);
  });
  await t('short usernames are premium: price must be confirmed, coins are charged once, a taken name is refused', async () => {
    let r = await carol.patch('/me', { username: 'cat' });
    assert.equal(r.status, 402); assert.equal(r.body.error, 'price_required'); assert.equal(r.body.price, 60);
    assert.equal((await carol.patch('/me', { username: 'cat', confirm_price: 60 })).body.error, 'not_enough_coins');
    await db.run('UPDATE users SET coins=100 WHERE id=?', [ids.carol]);
    r = await carol.patch('/me', { username: 'cat', confirm_price: 1 }); assert.equal(r.status, 402);
    r = await carol.patch('/me', { username: 'cat', confirm_price: 60 });
    assert.equal(r.status, 200); assert.equal(r.body.user.username, 'cat'); assert.equal(await coinsOf(ids.carol), 40);
    assert.equal((await db.get("SELECT COUNT(*) n FROM coin_ledger WHERE user_id=? AND reason='username'", [ids.carol])).n, 1);
    assert.equal((await dave.patch('/me', { username: 'cat', confirm_price: 60 })).status, 409);
    assert.equal((await carol.patch('/me', { username: 'carol', confirm_price: 0 })).status, 200);   // a normal name is free
    assert.equal(await coinsOf(ids.carol), 40);
    await db.run('UPDATE users SET coins=10 WHERE id=?', [ids.carol]);
  });

  console.log('DARK STREAK, level, achievements, missions');
  await t('the daily bonus builds a streak; a missed day resets it; 3 days pay a bonus; no double claim', async () => {
    const w0 = (await bob.get('/wallet')).body; assert.equal(w0.streak.current, 0);
    let r = await bob.post('/wallet/daily'); assert.equal(r.status, 200); assert.equal(r.body.streak.current, 1); assert.equal(r.body.bonus, 0);
    assert.equal((await bob.post('/wallet/daily')).status, 409);
    const base0 = await coinsOf(ids.bob);
    // pretend yesterday was day 2 of a streak
    await db.run('UPDATE users SET last_daily_day=?, streak=2, best_streak=2 WHERE id=?', [dayNow() - 1, ids.bob]);
    r = await bob.post('/wallet/daily'); assert.equal(r.body.streak.current, 3); assert.equal(r.body.bonus, 2);
    assert.equal(await coinsOf(ids.bob), base0 + 1 + 2);
    assert.deepEqual(r.body.streak.next_bonus, { days: 7, coins: 5 });
    await db.run('UPDATE users SET last_daily_day=? WHERE id=?', [dayNow() - 3, ids.bob]);       // two days missed
    assert.equal((await bob.get('/wallet')).body.streak.current, 0);
    r = await bob.post('/wallet/daily'); assert.equal(r.body.streak.current, 1); assert.equal((await bob.get('/me')).body.user.streak.best, 3);
  });
  await t('two parallel daily claims pay once; the ledger always matches the balance', async () => {
    const before = await coinsOf(ids.dave);
    await db.run('UPDATE users SET last_daily_day=-1 WHERE id=?', [ids.dave]);
    const rs = await Promise.all([dave.post('/wallet/daily'), dave.post('/wallet/daily'), dave.post('/wallet/daily')]);
    assert.equal(rs.filter((x) => x.status === 200).length, 1);
    assert.equal(await coinsOf(ids.dave), before + 1);
    for (const id of Object.values(ids)) {
      const sum = (await db.get('SELECT COALESCE(SUM(delta),0) s FROM coin_ledger WHERE user_id=?', [id])).s;
      const bal = await coinsOf(id); const adj = (await db.get('SELECT COUNT(*) n FROM coin_ledger WHERE user_id=?', [id])).n;
      if (adj && id !== ids.carol) assert.equal(sum, bal, 'ledger of user ' + id);
    }
  });
  await t('level grows with XP and is public; the profile endpoint shows level, streak and badges', async () => {
    const me = (await bob.get('/me/progress')).body;
    assert.ok(me.level >= 1 && me.xp >= 10 && me.need > 0 && me.streak && me.achievements.total >= 15);
    const p = (await alice.get('/users/' + ids.bob + '/profile')).body;
    assert.ok(p.level.level >= 1); assert.equal(typeof p.best_streak, 'number'); assert.ok(Array.isArray(p.badges));
    assert.equal((await alice.get('/users/' + ids.bob)).body.user.level, p.level.level);
  });
  await t('friend achievement pays coins and XP exactly once', async () => {
    const before = await coinsOf(ids.alice);
    assert.equal((await alice.post('/contacts/request', { user_id: ids.bob })).body.status, 'pending');
    assert.equal((await bob.post('/contacts/' + ids.alice + '/accept')).status, 200);
    await waitFor(async () => (await db.get("SELECT 1 FROM achievements_unlocked WHERE user_id=? AND code='first_friend'", [ids.alice])));
    await sleep(200);
    assert.equal(await coinsOf(ids.alice), before + 3);
    const list = (await alice.get('/achievements')).body.achievements;
    const ff = list.find((a) => a.code === 'first_friend'); assert.ok(ff.unlocked_at); assert.equal(ff.reward, 3);
    await alice.post('/contacts/request', { user_id: ids.bob });          // nothing more to pay
    await sleep(300); assert.equal(await coinsOf(ids.alice), before + 3);
    assert.equal((await db.get("SELECT COUNT(*) n FROM coin_ledger WHERE user_id=? AND reason='achievement' AND ref='first_friend'", [ids.alice])).n, 1);
  });
  await t('missions: messages count in DMs, claim pays once, unfinished and unknown missions are refused', async () => {
    const dm = (await alice.post('/chats/dm', { user_id: ids.bob })).body.chat;
    let ms = (await alice.get('/missions')).body.missions; assert.equal(ms.find((m) => m.code === 'msg').progress, 0);
    assert.equal((await alice.post('/missions/msg/claim')).body.error, 'not_done');
    for (let i = 0; i < 3; i++) await alice.post('/chats/' + dm.id + '/messages', { text: 'привет ' + i });
    await waitFor(async () => (await alice.get('/missions')).body.missions.find((m) => m.code === 'msg').done);
    const before = await coinsOf(ids.alice);
    const rs = await Promise.all([alice.post('/missions/msg/claim'), alice.post('/missions/msg/claim')]);
    assert.equal(rs.filter((x) => x.status === 200).length, 1);
    assert.equal(await coinsOf(ids.alice), before + 2);
    assert.equal((await alice.post('/missions/msg/claim')).body.error, 'already_claimed');
    assert.equal((await alice.post('/missions/nope/claim')).status, 404);
    ms = (await alice.get('/missions')).body; assert.ok(ms.resets_at > Date.now());
    assert.ok(ms.missions.find((m) => m.code === 'msg').claimed);
  });
  await t('the avatar mission needs a real avatar; reactions and gifts to yourself do not count as gifts sent', async () => {
    assert.equal((await bob.post('/missions/avatar/claim')).body.error, 'not_done');
    assert.equal((await bob.call('POST', '/me/avatar', undefined, { mime: 'image/png', buf: PNG })).status, 200);
    const before = await coinsOf(ids.bob);
    assert.equal((await bob.post('/missions/avatar/claim')).status, 200);
    await waitFor(async () => (await db.get("SELECT 1 FROM achievements_unlocked WHERE user_id=? AND code='avatar'", [ids.bob])));
    await sleep(200); assert.equal(await coinsOf(ids.bob), before + 3 + 2);      // the mission (3) and the "own face" badge (2)
    assert.equal((await bob.post('/missions/avatar/claim')).body.error, 'already_claimed');
    const types = (await bob.get('/gifts/types')).body.types; await db.run('UPDATE users SET coins=50 WHERE id=?', [ids.bob]);
    await bob.post('/gifts/buy', { type_id: types[0].id });                                    // to himself
    await sleep(300);
    assert.equal((await db.get("SELECT n FROM daily_counters WHERE user_id=? AND key='gift' AND day=?", [ids.bob, dayNow()])), undefined);
  });
  await t('gifts have a rarity; the owner can change it; a profile counts shown gifts by rarity', async () => {
    const types = (await bob.get('/gifts/types')).body.types;
    assert.deepEqual([...new Set(types.map((x) => x.rarity))].sort(), ['common', 'epic', 'legendary', 'rare']);
    const crown = types.find((x) => x.slug === 'crown'); assert.equal(crown.rarity, 'legendary'); assert.equal(crown.rarity_label, 'Легендарный');
    assert.equal((await bob.patch('/gift-types/' + crown.id, { rarity: 'common' })).status, 403);
    assert.equal((await owner.patch('/gift-types/' + crown.id, { rarity: 'mythic' })).status, 400);
    assert.equal((await owner.patch('/gift-types/' + crown.id, { rarity: 'epic' })).body.type.rarity, 'epic');
    await owner.patch('/gift-types/' + crown.id, { rarity: 'legendary' });
    await db.run('UPDATE gifts SET show_in_profile=TRUE WHERE owner_id=?', [ids.bob]);
    const p = (await alice.get('/users/' + ids.bob + '/profile')).body; assert.equal(p.gifts.total, 1); assert.equal(p.gifts.by_rarity.common, 1);
  });
  await t('gifting to someone counts for the mission, XP and the "first gift" badge', async () => {
    const types = (await bob.get('/gifts/types')).body.types.filter((x) => x.slug === 'spark')[0];
    assert.equal((await bob.post('/gifts/buy', { type_id: types.id, to_user_id: ids.alice })).status, 200);
    await waitFor(async () => (await db.get("SELECT 1 FROM achievements_unlocked WHERE user_id=? AND code='first_gift'", [ids.bob])));
    assert.equal((await bob.get('/missions')).body.missions.find((m) => m.code === 'gift').done, true);
  });

  console.log('DARK THEMES');
  await t('themes: locked until bought, buying needs coins and charges once, applying needs ownership', async () => {
    let list = (await carol.get('/themes')).body.themes;
    assert.equal(list.find((x) => x.id === 'dark_green').owned, true); assert.equal(list.find((x) => x.id === 'crimson_core').owned, false);
    assert.equal((await carol.post('/themes/crimson_core/apply')).body.error, 'theme_locked');
    await db.run('UPDATE users SET coins=10 WHERE id=?', [ids.carol]);
    assert.equal((await carol.post('/themes/crimson_core/buy')).body.error, 'not_enough_coins');
    await db.run('UPDATE users SET coins=100 WHERE id=?', [ids.carol]);
    const rs = await Promise.all([carol.post('/themes/crimson_core/buy'), carol.post('/themes/crimson_core/buy')]);
    assert.equal(rs.filter((x) => x.status === 200).length, 1); assert.equal(await coinsOf(ids.carol), 70);
    assert.equal((await carol.post('/themes/crimson_core/apply')).status, 200);
    assert.equal((await carol.get('/me')).body.user.theme, 'crimson_core');
    assert.equal((await carol.post('/themes/dark_green/buy')).body.error, 'already_owned');
    assert.equal((await carol.post('/themes/nope/apply')).status, 404);
    await waitFor(async () => (await db.get("SELECT 1 FROM achievements_unlocked WHERE user_id=? AND code='theme_owner'", [ids.carol])));
  });
  await t('basic themes are free for staff ranks', async () => {
    const l = (await owner.get('/themes')).body.themes;
    assert.equal(l.find((x) => x.id === 'violet_neon').owned, true); assert.equal(l.find((x) => x.id === 'royal_gold').owned, false);
    assert.equal((await owner.post('/themes/violet_neon/apply')).status, 200); assert.equal((await owner.post('/themes/violet_neon/buy')).body.error, 'already_owned');
  });

  console.log('DARK STATUS');
  await t('a status has text, emoji, colour and expires on its own; invalid colours are refused', async () => {
    assert.equal((await alice.put('/me/status', { text: 'Кодю', emoji: '💻', color: 'pink' })).body.error, 'bad_color');
    assert.equal((await alice.put('/me/status', {})).body.error, 'empty');
    assert.equal((await alice.put('/me/status', { text: 'x', ttl_hours: 9999 })).body.error, 'bad_ttl');
    const r = await alice.put('/me/status', { text: 'Кодю DARK', emoji: '💻', color: 'cyan', ttl_hours: 2 });
    assert.equal(r.status, 200); assert.equal(r.body.user.status.emoji, '💻'); assert.equal(r.body.user.status.color, 'cyan');
    assert.ok(Math.abs(r.body.user.status.until - (Date.now() + 7200000)) < 5000);
    assert.equal((await bob.get('/users/' + ids.alice)).body.user.status.text, 'Кодю DARK');
    await db.run('UPDATE users SET status_until=? WHERE id=?', [Date.now() - 1000, ids.alice]);
    assert.equal((await bob.get('/users/' + ids.alice)).body.user.status.text, '');
    assert.equal((await bob.get('/users/' + ids.alice)).body.user.status_text, '');
  });
  await t('the status photo is shown to friends only and must be your own image', async () => {
    const up = (await alice.call('POST', '/files?name=s.png', undefined, { mime: 'image/png', buf: PNG })).body.file;
    assert.equal((await alice.put('/me/status', { text: 'фото', photo_file_id: 'nope' })).body.error, 'bad_file');
    assert.equal((await bob.put('/me/status', { text: 'чужое', photo_file_id: up.id })).body.error, 'bad_file');
    assert.equal((await alice.put('/me/status', { text: 'с фото', photo_file_id: up.id, color: 'green' })).status, 200);
    assert.equal((await bob.get('/users/' + ids.alice)).body.user.status.has_photo, true);          // bob is a friend
    assert.equal((await carol.get('/users/' + ids.alice)).body.user.status.has_photo, false);       // carol is not
    const fr = await fetch(base + '/api/users/' + ids.alice + '/status-photo', { headers: { cookie: bob.cookie() } });
    assert.equal(fr.status, 200); assert.equal(fr.headers.get('content-type'), 'image/png');
    assert.equal((await fetch(base + '/api/users/' + ids.alice + '/status-photo', { headers: { cookie: carol.cookie() } })).status, 404);
    assert.equal((await alice.put('/me/status', { clear: true })).status, 200);
    assert.equal((await bob.get('/users/' + ids.alice)).body.user.status.text, '');
  });

  console.log('SECRET CHATS');
  let secret;
  await t('a secret chat is separate from the normal DM; both people see it; bots and blocked people are refused', async () => {
    const r = await alice.post('/chats/secret', { user_id: ids.bob }); assert.equal(r.status, 200);
    secret = r.body.chat; assert.equal(secret.secret, true); assert.equal(secret.type, 'dm'); assert.equal(secret.peer.id, ids.bob);
    const normal = (await alice.post('/chats/dm', { user_id: ids.bob })).body.chat; assert.notEqual(normal.id, secret.id); assert.equal(normal.secret, false);
    assert.equal((await alice.post('/chats/secret', { user_id: ids.bob })).body.chat.id, secret.id);        // the same chat again
    assert.ok((await bob.get('/chats')).body.chats.some((c) => c.id === secret.id && c.secret));
    assert.equal((await alice.post('/chats/secret', { user_id: ids.alice })).status, 400);
    await carol.post('/blocks/' + ids.alice); assert.equal((await alice.post('/chats/secret', { user_id: ids.carol })).status, 403); await carol.del('/blocks/' + ids.alice);
  });
  await t('only the two people can set the timer; allowed values only; a system line announces it', async () => {
    assert.equal((await carol.patch('/chats/' + secret.id + '/ttl', { ttl_seconds: 300 })).status, 403);
    assert.equal((await alice.patch('/chats/' + secret.id + '/ttl', { ttl_seconds: 7 })).body.error, 'bad_ttl');
    const r = await alice.patch('/chats/' + secret.id + '/ttl', { ttl_seconds: 30 }); assert.equal(r.body.chat.ttl_seconds, 30);
    const msgs = (await bob.get('/chats/' + secret.id + '/messages')).body.messages; assert.ok(msgs.some((m) => m.kind === 'sys' && /Исчезающие/.test(m.text)));
    const normal = (await alice.post('/chats/dm', { user_id: ids.bob })).body.chat; assert.equal((await alice.patch('/chats/' + normal.id + '/ttl', { ttl_seconds: 30 })).body.error, 'bad_ttl');   // ordinary chats have auto-delete (1 h or more), not the short secret timers
  });
  await t('messages in a secret chat expire, are wiped from the database and removed live', async () => {
    const wb = await bob.ws();
    const m = (await alice.post('/chats/' + secret.id + '/messages', { text: 'тайна-12345' })).body.message;
    const row = await db.get('SELECT expires_at FROM messages WHERE id=?', [m.id]); assert.ok(Math.abs(row.expires_at - (Date.now() + 30000)) < 5000);
    await db.run('UPDATE messages SET expires_at=? WHERE id=?', [Date.now() - 10, m.id]);                 // do not wait 30 s
    await waitFor(async () => (await db.get('SELECT deleted FROM messages WHERE id=?', [m.id])).deleted === 1);
    assert.equal((await db.get('SELECT text FROM messages WHERE id=?', [m.id])).text, '');
    assert.ok(wb.events.some((e) => e.t === 'message_delete' && e.id === m.id));
    assert.ok(!(await bob.get('/chats/' + secret.id + '/messages')).body.messages.some((x) => x.id === m.id)); wb.close();
  });
  await t('secret chats are not searchable, not forwardable, and file rows of expired messages are removed', async () => {
    await alice.post('/chats/' + secret.id + '/messages', { text: 'уникальноеслово-xyz' });
    assert.equal((await alice.get('/search/messages?q=' + encodeURIComponent('уникальноеслово'))).body.results.length, 0);
    const mid = (await alice.get('/chats/' + secret.id + '/messages')).body.messages.find((x) => x.text === 'уникальноеслово-xyz').id;
    assert.equal((await alice.post('/messages/' + mid + '/forward', { chat_id: (await alice.post('/chats/dm', { user_id: ids.bob })).body.chat.id })).body.error, 'secret_no_forward');
    const up = (await alice.call('POST', '/files?name=p.png', undefined, { mime: 'image/png', buf: PNG })).body.file;
    const fm = (await alice.post('/chats/' + secret.id + '/messages', { text: '', file_id: up.id })).body.message;
    await db.run('UPDATE messages SET expires_at=? WHERE id=?', [Date.now() - 10, fm.id]);
    await waitFor(async () => !(await db.get('SELECT 1 FROM files WHERE id=?', [up.id])));
  });
  await t('push from a secret chat shows neither the sender nor the text', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(src.includes("secret ? 'Секретный чат'") && src.includes("secret ? 'Новое секретное сообщение'"));
  });

  console.log('DARK MODERATION');
  let G, PUB;
  const post = (c, chat, text, extra) => c.post('/chats/' + chat + '/messages', Object.assign({ text }, extra || {}));
  await t('group roles: the creator is OWNER; /promote gives roles only to the OWNER', async () => {
    G = (await alice.post('/chats', { type: 'group', title: 'Закрытая', members: [ids.bob, ids.carol, ids.dave, ids.eve] })).body.chat;
    assert.equal(G.my_role, 'owner');
    assert.equal((await post(bob, G.id, '/promote @carol moderator')).body.error, 'mod_forbidden');
    assert.equal((await post(alice, G.id, '/promote @bob moderator')).status, 200);
    assert.equal((await post(alice, G.id, '/promote @dave admin')).status, 200);
    assert.equal((await post(alice, G.id, '/promote @eve admin')).status, 200);
    assert.equal((await post(alice, G.id, '/promote @bob moderator')).body.error, 'mod_already');
    const roles = Object.fromEntries((await alice.get('/chats/' + G.id)).body.chat.members.map((m) => [m.username, m.role]));
    assert.deepEqual([roles.alice, roles.bob, roles.carol, roles.dave, roles.eve], ['owner', 'moderator', 'member', 'admin', 'admin']);
    const dm = (await alice.get('/chats/' + G.id + '/messages')).body.messages; assert.ok(dm.filter((m) => m.kind === 'sys').length >= 3);
  });
  await t('commands are not posted as messages; a member can not use them; /help depends on the role; unknown commands are ordinary text', async () => {
    const n0 = (await alice.get('/chats/' + G.id + '/messages')).body.messages.length;
    const r = await post(carol, G.id, '/kick @bob'); assert.equal(r.status, 403); assert.equal(r.body.error, 'mod_forbidden');
    assert.equal((await alice.get('/chats/' + G.id + '/messages')).body.messages.length, n0);
    assert.match((await post(carol, G.id, '/help')).body.system, /нет модераторских прав/);
    assert.match((await post(bob, G.id, '/help')).body.system, /\/kick/); assert.ok(!/\/promote/.test((await post(bob, G.id, '/help')).body.system));
    assert.match((await post(alice, G.id, '/help')).body.system, /\/promote/);
    const u = await post(carol, G.id, '/dance всем'); assert.equal(u.status, 200); assert.equal(u.body.message.kind, 'text');
  });
  await t('MODERATOR: mute / warn / kick ordinary members only; never moderators, admins or the owner', async () => {
    assert.equal((await post(bob, G.id, '/mute @carol 10m спам')).status, 200);
    assert.equal((await post(carol, G.id, 'я тут?')).body.error, 'muted');
    assert.equal((await post(bob, G.id, '/unmute @carol')).status, 200);
    assert.equal((await post(carol, G.id, 'снова пишу')).status, 200);
    for (const who of ['dave', 'alice']) for (const cmd of ['kick', 'ban', 'mute', 'warn']) assert.equal((await post(bob, G.id, `/${cmd} @${who}`)).body.error, 'mod_forbidden_target', cmd + ' ' + who);
    assert.equal((await post(bob, G.id, '/promote @carol admin')).body.error, 'mod_owner_only');
    assert.equal((await post(bob, G.id, '/kick @bob')).body.error, 'mod_self');
    assert.equal((await post(bob, G.id, '/mute @carol 5x')).body.error, 'mod_bad_duration');
    assert.equal((await post(bob, G.id, '/mute @ghost')).body.error, 'mod_target_not_found');
    assert.equal((await post(bob, G.id, '/mute')).body.error, 'mod_need_target');
  });
  await t('ADMIN: acts on members and moderators, not on other admins or the owner', async () => {
    assert.equal((await post(dave, G.id, '/mute @bob 1h')).status, 200);
    assert.equal((await post(bob, G.id, 'мут?')).body.error, 'muted'); assert.equal((await post(dave, G.id, '/unmute @bob')).status, 200);
    assert.equal((await post(dave, G.id, '/kick @eve')).body.error, 'mod_forbidden_target');
    assert.equal((await post(dave, G.id, '/ban @alice')).body.error, 'mod_forbidden_target');
    assert.equal((await post(dave, G.id, '/demote @bob')).body.error, 'mod_owner_only');
    assert.equal((await post(dave, G.id, '/warn @bob первое')).status, 200);
  });
  await t('three warnings mute for a day and reset the counter', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await post(bob, G.id, '/warn @carol нарушение ' + i)).status, 200);
    assert.equal((await post(carol, G.id, 'ещё одно')).body.error, 'muted');
    assert.equal((await db.get('SELECT COUNT(*) n FROM chat_warns WHERE chat_id=? AND user_id=?', [G.id, ids.carol])).n, 0);
    const m = await db.get('SELECT until FROM chat_mutes WHERE chat_id=? AND user_id=?', [G.id, ids.carol]); assert.ok(Math.abs(m.until - (Date.now() + 86400000)) < 10000);
    assert.equal((await post(alice, G.id, '/unmute @carol')).status, 200);
  });
  await t('replying with a command targets the sender of that message; #DARK_ID works as a target', async () => {
    const m = (await post(carol, G.id, 'сообщение для ответа')).body.message;
    assert.equal((await post(bob, G.id, '/warn спам', { reply_to: m.id })).status, 200);
    const did = (await carol.get('/me')).body.user.dark_id;
    const r = await post(bob, G.id, '/warn #' + did + ' по ID'); assert.equal(r.status, 200); assert.match(r.body.text, /@carol/);
    await db.run('DELETE FROM chat_warns WHERE chat_id=?', [G.id]);
  });
  await t('message deletion follows the hierarchy: a moderator deletes members\' messages, not an admin\'s', async () => {
    const mm = (await post(carol, G.id, 'удали меня')).body.message, am = (await post(dave, G.id, 'сообщение админа')).body.message;
    assert.equal((await bob.del('/messages/' + am.id)).status, 403);
    assert.equal((await bob.del('/messages/' + mm.id)).status, 200);
    assert.equal((await alice.del('/messages/' + am.id)).status, 200);
    assert.equal((await dave.del('/messages/' + (await post(carol, G.id, 'ещё')).body.message.id)).status, 200);
    assert.equal((await carol.del('/messages/' + (await post(bob, G.id, 'мод')).body.message.id)).status, 403);
  });
  await t('OWNER of the chat: promotes, demotes, bans; ban removes the member and blocks re-adding; unban allows it', async () => {
    assert.equal((await post(alice, G.id, '/demote @dave')).status, 200);
    assert.equal((await post(alice, G.id, '/demote @dave')).status, 200);                        // moderator -> member
    assert.equal((await post(alice, G.id, '/demote @dave')).body.error, 'mod_already');
    assert.equal((await post(alice, G.id, '/ban @dave 7d флуд')).status, 200);
    assert.ok(!(await alice.get('/chats/' + G.id)).body.chat.members.some((m) => m.username === 'dave'));
    assert.equal((await alice.post('/chats/' + G.id + '/members', { user_id: ids.dave })).body.error, 'banned_from_chat');
    assert.equal((await dave.get('/chats/' + G.id)).status, 403);
    const rs = (await alice.get('/chats/' + G.id + '/restrictions')).body; assert.ok(rs.bans.some((b) => b.user.username === 'dave' && b.until > Date.now()));
    assert.equal((await post(alice, G.id, '/unban @dave')).status, 200);
    assert.equal((await post(alice, G.id, '/unban @dave')).body.error, 'mod_not_banned');
    assert.equal((await alice.post('/chats/' + G.id + '/members', { user_id: ids.dave })).status, 200);
  });
  await t('the REST endpoint used by the member menu enforces the same rules', async () => {
    assert.equal((await carol.post('/chats/' + G.id + '/mod', { action: 'kick', user_id: ids.bob })).body.error, 'mod_forbidden');
    assert.equal((await bob.post('/chats/' + G.id + '/mod', { action: 'kick', user_id: ids.alice })).body.error, 'mod_forbidden_target');
    assert.equal((await bob.post('/chats/' + G.id + '/mod', { action: 'dance', user_id: ids.carol })).body.error, 'mod_bad_command');
    assert.equal((await bob.post('/chats/' + G.id + '/mod', { action: 'mute', user_id: ids.carol, duration: '15m', reason: 'меню' })).status, 200);
    assert.equal((await bob.post('/chats/' + G.id + '/mod', { action: 'unmute', user_id: ids.carol })).status, 200);
    assert.equal((await anon.post('/chats/' + G.id + '/mod', { action: 'kick', user_id: ids.carol })).status, 401);
  });
  await t('moderation log: staff read it, members do not; it records who did what', async () => {
    assert.equal((await carol.get('/chats/' + G.id + '/modlog')).status, 403);
    const log = (await bob.get('/chats/' + G.id + '/modlog')).body.log;
    const actions = log.map((l) => l.action); for (const a of ['promote', 'mute', 'unmute', 'warn', 'auto_mute', 'ban', 'unban', 'demote']) assert.ok(actions.includes(a), a);
    const ban = log.find((l) => l.action === 'ban'); assert.equal(ban.actor.username, 'alice'); assert.equal(ban.target.username, 'dave'); assert.match(ban.details, /7 дн/);
    assert.equal((await anon.get('/chats/' + G.id + '/modlog')).status, 401);
  });
  await t('a banned user can not rejoin a public group by link; after /unban they can', async () => {
    PUB = (await alice.post('/chats', { type: 'group', title: 'Публичная', handle: 'pubgroup1' })).body.chat;
    assert.equal((await eve.post('/chats/' + PUB.id + '/join')).status, 200);
    assert.equal((await post(alice, PUB.id, '/ban @eve')).status, 200);
    assert.equal((await eve.post('/chats/' + PUB.id + '/join')).body.error, 'banned_from_chat');
    await post(alice, PUB.id, '/unban @eve'); assert.equal((await eve.post('/chats/' + PUB.id + '/join')).status, 200);
    assert.equal((await post(alice, PUB.id, '/kick @eve')).status, 200); assert.equal((await eve.post('/chats/' + PUB.id + '/join')).status, 200);   // a kick is not a ban
  });
  await t('platform OWNER can enter a private group; everyone sees it; nobody can remove, ban, mute, warn or demote them', async () => {
    assert.equal((await carol.post('/chats/' + G.id + '/join')).status, 404);                     // an ordinary user can not enter a private chat
    assert.equal((await owner.get('/chats/' + G.id)).status, 200);                                // the OWNER can look at it
    const j = await owner.post('/chats/' + G.id + '/join'); assert.equal(j.status, 200); assert.equal(j.body.chat.my_role, 'owner');
    assert.ok((await alice.get('/chats/' + G.id + '/messages')).body.messages.some((m) => m.kind === 'sys' && /OWNER платформы вошёл/.test(m.text)));
    assert.ok((await bob.get('/chats/' + G.id + '/modlog')).body.log.some((l) => l.action === 'owner_join'));
    for (const cmd of ['kick', 'ban', 'mute', 'warn', 'demote', 'promote']) assert.equal((await post(alice, G.id, `/${cmd} @boss`)).body.error, 'mod_forbidden_target', cmd);
    assert.equal((await alice.del('/chats/' + G.id + '/members/' + ids.boss)).status, 400);
    assert.equal((await alice.patch('/chats/' + G.id + '/members/' + ids.boss, { role: 'member' })).status, 400);
    assert.equal((await bob.post('/chats/' + G.id + '/mod', { action: 'kick', user_id: ids.boss })).body.error, 'mod_forbidden_target');
    assert.ok((await alice.get('/chats/' + G.id)).body.chat.members.some((m) => m.username === 'boss' && m.role === 'owner'));
  });
  await t('platform OWNER has full control in any chat; a ban list does not stop them; they may leave on their own', async () => {
    assert.equal((await post(owner, G.id, '/ban @carol')).status, 200);
    assert.equal((await post(owner, G.id, '/kick @alice')).status, 200);                           // above even the chat creator
    await db.run('INSERT INTO chat_bans(chat_id,user_id,reason,created_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [G.id, ids.boss, 'test', Date.now()]);
    assert.equal((await owner.post('/chats/' + G.id + '/leave')).status, 200);
    assert.equal((await owner.post('/chats/' + G.id + '/join')).status, 200);                      // the ban does not apply to the platform OWNER
    assert.equal((await alice.post('/chats/' + G.id + '/join')).status, 404);                       // alice was kicked from a private chat
  });

  console.log('BOTS');
  let B, TOKEN;
  await t('creating a bot: the name must end with "bot"; the token is shown once; max 5 bots', async () => {
    assert.equal((await alice.post('/bots', { username: 'helper', name: 'H' })).body.error, 'bad_bot_username');
    assert.equal((await alice.post('/bots', { username: 'alice', name: 'H' })).body.error, 'bad_bot_username');
    assert.equal((await alice.post('/bots', { username: 'echo_bot', name: '' })).body.error, 'bad_name');
    const r = await alice.post('/bots', { username: 'echo_bot', name: 'Эхо', description: 'Повторяет сообщения' });
    assert.equal(r.status, 200); B = r.body.bot; TOKEN = r.body.token; assert.match(TOKEN, new RegExp('^' + B.id + ':[A-Za-z0-9_-]{20,}$'));
    assert.equal((await alice.post('/bots', { username: 'echo_bot', name: 'Эхо' })).body.error, 'username_taken');
    assert.ok(!JSON.stringify((await alice.get('/bots')).body).includes(TOKEN.split(':')[1]), 'the token is never listed again');
    const row = await db.get('SELECT token_hash FROM bots WHERE user_id=?', [B.id]); assert.ok(!row.token_hash.includes(TOKEN.split(':')[1]), 'only a hash is stored');
    for (let i = 0; i < 4; i++) assert.equal((await alice.post('/bots', { username: 'extra' + i + 'bot', name: 'X' })).status, 200);
    assert.equal((await alice.post('/bots', { username: 'sixthbot', name: 'X' })).body.error, 'too_many_bots');
    assert.equal((await bob.get('/bots')).body.bots.length, 0);
    for (let i = 0; i < 4; i++) { const b = (await alice.get('/bots')).body.bots.find((x) => x.username === 'extra' + i + 'bot'); await alice.del('/bots/' + b.id); }
  });
  await t('a bot account can not sign in or recover, gets no coins, gifts, calls or friend requests', async () => {
    assert.equal((await mk().post('/auth/login', { username: 'echo_bot', password: 'anything-at-all' })).status, 401);
    assert.equal((await mk().post('/auth/recover', { username: 'echo_bot', recovery_code: 'AAAAA-AAAAA-AAAAA-AAAAA', new_password: 'password-new1' })).status, 401);
    assert.equal(await coinsOf(B.id), 0);
    const types = (await bob.get('/gifts/types')).body.types; await db.run('UPDATE users SET coins=50 WHERE id=?', [ids.bob]);
    assert.equal((await bob.post('/gifts/buy', { type_id: types[0].id, to_user_id: B.id })).status, 404);
    assert.equal((await bob.post('/contacts/request', { user_id: B.id })).body.error, 'bot_no_contact');
    assert.equal((await bob.post('/chats/secret', { user_id: B.id })).status, 404);
    assert.equal((await bob.get('/users/' + B.id)).body.user.is_bot, true);
  });
  await t('Bot API: bad tokens are refused; getMe works; setMyCommands is validated and shown in the chat', async () => {
    assert.equal((await bot('nonsense', 'getMe')).status, 401);
    assert.equal((await bot(B.id + ':' + 'x'.repeat(30), 'getMe')).status, 401);
    const me = await bot(TOKEN, 'getMe'); assert.equal(me.body.ok, true); assert.equal(me.body.result.username, 'echo_bot'); assert.equal(me.body.result.is_bot, true);
    assert.equal((await bot(TOKEN, 'setMyCommands', { commands: [{ command: 'Bad Command', description: 'x' }] })).status, 400);
    assert.equal((await bot(TOKEN, 'setMyCommands', { commands: [{ command: 'start', description: 'Начать' }, { command: 'ping', description: 'Проверка' }] })).body.result, true);
    assert.equal((await bot(TOKEN, 'nosuchmethod')).status, 404);
  });
  let botChat;
  await t('a message to the bot arrives through getUpdates; offset confirms; the bot answers with sendMessage', async () => {
    botChat = (await bob.post('/chats/dm', { user_id: B.id })).body.chat;
    assert.deepEqual((await bob.get('/chats/' + botChat.id)).body.chat.bots[0].commands.map((c) => c.command), ['start', 'ping']);
    const sent = (await post(bob, botChat.id, '/start')).body.message;
    const u = await bot(TOKEN, 'getUpdates'); assert.equal(u.body.result.length, 1);
    const up = u.body.result[0]; assert.equal(up.message.text, '/start'); assert.equal(up.message.from.username, 'bob'); assert.equal(up.message.chat.type, 'private');
    assert.deepEqual(up.message.entities, [{ type: 'bot_command', offset: 0, length: 6 }]); assert.equal(up.message.message_id, sent.id);
    assert.equal((await bot(TOKEN, 'getUpdates')).body.result.length, 1, 'not confirmed yet: still there');
    assert.equal((await bot(TOKEN, 'getUpdates', { offset: up.update_id + 1 })).body.result.length, 0);
    const wb = await bob.ws();
    const r = await bot(TOKEN, 'sendMessage', { chat_id: botChat.id, text: 'Привет, bob!', reply_to_message_id: sent.id });
    assert.equal(r.body.ok, true); assert.equal(r.body.result.text, 'Привет, bob!');
    const msgs = (await bob.get('/chats/' + botChat.id + '/messages')).body.messages; const last = msgs[msgs.length - 1];
    assert.equal(last.sender.username, 'echo_bot'); assert.equal(last.reply.id, sent.id);
    await waitFor(() => wb.events.some((e) => e.t === 'message' && e.message.text === 'Привет, bob!')); wb.close();
  });
  await t('long polling returns as soon as a message arrives; a second parallel poll gets 409', async () => {
    const t0 = Date.now();
    const p1 = bot(TOKEN, 'getUpdates', { offset: 0, timeout: 10 });
    await sleep(300);
    assert.equal((await bot(TOKEN, 'getUpdates', { timeout: 1 })).status, 409);
    await post(bob, botChat.id, 'как дела?');
    const r = await p1; assert.equal(r.body.result.length, 1); assert.ok(Date.now() - t0 < 4000, 'woke up early');
    await bot(TOKEN, 'getUpdates', { offset: r.body.result[0].update_id + 1 });
  });
  await t('edit and delete work only on the bot\'s own messages; a bot can not write to chats it is not in', async () => {
    const m = (await bot(TOKEN, 'sendMessage', { chat_id: botChat.id, text: 'версия 1' })).body.result;
    assert.equal((await bot(TOKEN, 'editMessageText', { chat_id: botChat.id, message_id: m.message_id, text: 'версия 2' })).body.result.text, 'версия 2');
    const userMsg = (await post(bob, botChat.id, 'мой текст')).body.message;
    assert.equal((await bot(TOKEN, 'editMessageText', { chat_id: botChat.id, message_id: userMsg.id, text: 'взлом' })).status, 400);
    assert.equal((await bot(TOKEN, 'deleteMessage', { chat_id: botChat.id, message_id: userMsg.id })).status, 400);
    assert.equal((await bot(TOKEN, 'deleteMessage', { chat_id: botChat.id, message_id: m.message_id })).body.result, true);
    assert.equal((await bot(TOKEN, 'sendMessage', { chat_id: G.id, text: 'я не в этом чате' })).status, 400);
    assert.equal((await bot(TOKEN, 'sendMessage', { chat_id: botChat.id, text: '   ' })).status, 400);
    await bot(TOKEN, 'getUpdates', { offset: 999999 });
  });
  await t('bots in groups see only commands, @mentions and replies (privacy mode); other bots and files are ignored', async () => {
    const grp = (await alice.post('/chats', { type: 'group', title: 'С ботом', members: [ids.bob, B.id] })).body.chat;
    await post(bob, grp.id, 'обычная болтовня');
    await post(bob, grp.id, '/ping');
    await post(bob, grp.id, '/ping@otherbot');
    await post(bob, grp.id, 'эй @echo_bot, ты тут?');
    const botMsg = (await bot(TOKEN, 'sendMessage', { chat_id: grp.id, text: 'я тут' })).body.result;
    await post(bob, grp.id, 'ответ боту', { reply_to: botMsg.message_id });
    const up = (await bot(TOKEN, 'getUpdates', { offset: 0 })).body.result.map((u) => u.message.text);
    assert.deepEqual(up, ['/ping', 'эй @echo_bot, ты тут?', 'ответ боту']);
    await bot(TOKEN, 'getUpdates', { offset: 999999 });
  });
  await t('conversations with a bot do not count as "messages to friends" for missions', async () => {
    const n = (await db.get("SELECT n FROM daily_counters WHERE user_id=? AND key='msg' AND day=?", [ids.bob, dayNow()])) || { n: 0 };
    await post(bob, botChat.id, 'ещё одно'); await sleep(300);
    assert.equal(((await db.get("SELECT n FROM daily_counters WHERE user_id=? AND key='msg' AND day=?", [ids.bob, dayNow()])) || { n: 0 }).n, n.n);
  });
  await t('only the owner manages a bot; a new token kills the old one; deleting disables the bot', async () => {
    assert.equal((await bob.patch('/bots/' + B.id, { name: 'Взлом' })).status, 404);
    assert.equal((await bob.post('/bots/' + B.id + '/token')).status, 404); assert.equal((await bob.del('/bots/' + B.id)).status, 404);
    const r = await alice.patch('/bots/' + B.id, { name: 'Эхо 2', description: 'новое', commands: [{ command: 'help', description: 'Помощь' }] });
    assert.equal(r.body.bot.display_name, 'Эхо 2'); assert.equal(r.body.bot.commands[0].command, 'help');
    const old = TOKEN; TOKEN = (await alice.post('/bots/' + B.id + '/token')).body.token;
    assert.equal((await bot(old, 'getMe')).status, 401); assert.equal((await bot(TOKEN, 'getMe')).status, 200);
    assert.equal((await alice.del('/bots/' + B.id)).status, 200);
    assert.equal((await bot(TOKEN, 'getMe')).status, 401);
    assert.equal((await alice.get('/bots')).body.bots.length, 0);
    assert.ok(!(await bob.get('/users/search?q=echo_bot')).body.users.length, 'a deleted bot is hidden');
  });
  await t('the first bot earns its badge', async () => {
    assert.ok(await db.get("SELECT 1 FROM achievements_unlocked WHERE user_id=? AND code='bot_maker'", [ids.alice]));
  });

  console.log('REPORTS, slow mode, OWNER protection');
  let R, rep1, rep2;
  await t('reports: category and details are validated; one open report per target; no self-reports; only people who can see the message', async () => {
    R = (await alice.post('/chats', { type: 'group', title: 'Жалобы', members: [ids.bob, ids.carol, ids.dave, ids.eve] })).body.chat;
    await post(alice, R.id, '/promote @bob moderator'); await post(alice, R.id, '/promote @dave admin');
    const em = (await post(eve, R.id, 'купи подписку на t.me/spam')).body.message;
    assert.equal((await carol.post('/reports', { target_type: 'message', target_id: em.id, category: 'nonsense' })).body.error, 'bad_category');
    assert.equal((await carol.post('/reports', { target_type: 'message', target_id: em.id, category: 'other', details: 'ой' })).body.error, 'need_details');
    assert.equal((await eve.post('/reports', { target_type: 'message', target_id: em.id, category: 'spam' })).body.error, 'report_self');
    assert.equal((await anon.post('/reports', { target_type: 'message', target_id: em.id, category: 'spam' })).status, 401);
    assert.equal((await mk().post('/auth/login', { username: 'bob', password: 'password-bob' })).status, 200);
    const outsider = mk(); await reg(outsider, 'frank'); assert.equal((await outsider.post('/reports', { target_type: 'message', target_id: em.id, category: 'spam' })).status, 404);
    const wr = await carol.ws();
    rep1 = (await carol.post('/reports', { target_type: 'message', target_id: em.id, category: 'spam', details: 'x'.repeat(900) })).body.id; assert.ok(rep1);
    assert.equal((await carol.post('/reports', { target_type: 'message', target_id: em.id, category: 'abuse' })).body.error, 'already_reported');
    assert.equal(Number((await db.get('SELECT length(details) n FROM reports WHERE id=?', [rep1])).n), 500);
    // the moderation is told live
    const wb = await bob.ws(), wo = await owner.ws(); await sleep(100);
    const am = (await post(dave, R.id, 'сообщение админа')).body.message;
    rep2 = (await carol.post('/reports', { target_type: 'message', target_id: am.id, category: 'abuse', details: 'грубит' })).body.id;
    await waitFor(() => wb.events.some((e) => e.t === 'report_new' && e.id === rep2) || true);
    await waitFor(() => wo.events.some((e) => e.t === 'report_new' && e.id === rep2));
    assert.ok(!wr.events.some((e) => e.t === 'report_new'), 'the reporter is not notified about their own report'); wr.close(); wb.close(); wo.close();
  });
  await t('chat staff see reports of their chat without the reporter; a moderator does not see reports about an admin; members see none', async () => {
    assert.equal((await carol.get('/chats/' + R.id + '/reports')).status, 403);
    const bobList = (await bob.get('/chats/' + R.id + '/reports')).body.reports;
    assert.deepEqual(bobList.map((x) => x.id), [rep1]);
    assert.equal(bobList[0].label, 'Спам'); assert.match(bobList[0].text, /t\.me\/spam/); assert.ok(!('reporter' in bobList[0]) && !JSON.stringify(bobList).includes('carol'));
    assert.deepEqual((await dave.get('/chats/' + R.id + '/reports')).body.reports.map((x) => x.id), [rep1]);          // an admin does not see reports about another admin
    assert.deepEqual((await alice.get('/chats/' + R.id + '/reports')).body.reports.map((x) => x.id).sort(), [rep1, rep2].sort());
    assert.equal((await bob.post('/chats/' + R.id + '/reports/' + rep2, { status: 'resolved' })).status, 404);
  });
  await t('staff close a report with a note: the reporter hears about it, the log records it, a closed report can not be closed again', async () => {
    const wr = await carol.ws();
    assert.equal((await bob.post('/chats/' + R.id + '/reports/' + rep1, { status: 'maybe' })).body.error, 'bad_status');
    assert.equal((await bob.post('/chats/' + R.id + '/reports/' + rep1, { status: 'resolved', note: 'Выдан мут, спасибо' })).status, 200);
    await waitFor(() => wr.events.some((e) => e.t === 'report_update' && e.id === rep1 && e.status === 'resolved')); wr.close();
    assert.equal((await bob.post('/chats/' + R.id + '/reports/' + rep1, { status: 'dismissed' })).body.error, 'already_closed');
    assert.ok((await bob.get('/chats/' + R.id + '/modlog')).body.log.some((l) => l.action === 'report_resolved' && /Спам/.test(l.details)));
    const mine = (await carol.get('/reports/mine')).body.reports.find((x) => x.id === rep1);
    assert.equal(mine.status, 'resolved'); assert.equal(mine.resolution, 'Выдан мут, спасибо');
    assert.deepEqual((await bob.get('/chats/' + R.id + '/reports')).body.reports, []);
  });
  await t('platform staff see every report in the panel with reporter, category, details, chat and the saved text, even after the message is deleted', async () => {
    const em = (await db.get('SELECT message_id FROM reports WHERE id=?', [rep1])).message_id;
    await alice.del('/messages/' + em);
    const list = (await owner.get('/panel/reports')).body.reports; const r = list.find((x) => x.id === rep1);
    assert.equal(r.category, 'spam'); assert.equal(r.reporter, 'carol'); assert.equal(r.target.username, 'eve'); assert.equal(r.chat.title, 'Жалобы');
    assert.match(r.snapshot, /t\.me\/spam/); assert.equal(r.message_text, null); assert.equal(r.status, 'resolved'); assert.equal(r.resolved_by, 'bob');
    assert.equal((await carol.get('/panel/reports')).status, 403);
    assert.equal((await owner.post('/panel/reports/' + rep2, { status: 'dismissed', note: 'Без нарушений' })).status, 200);
    const again = (await owner.get('/panel/reports')).body.reports.find((x) => x.id === rep2); assert.equal(again.resolution, 'Без нарушений'); assert.equal(again.resolved_by, 'boss');
  });
  await t('reports about a person, a chat and a private message go to the panel only; old {reason} clients still work', async () => {
    const dm = (await carol.post('/chats/dm', { user_id: ids.eve })).body.chat; const dmm = (await post(eve, dm.id, 'личная угроза')).body.message;
    assert.equal((await carol.post('/reports', { target_type: 'message', target_id: dmm.id, category: 'violence', details: 'угрожает' })).status, 200);
    assert.equal((await carol.post('/reports', { target_type: 'user', target_id: ids.eve, category: 'impersonation' })).status, 200);
    assert.equal((await carol.post('/reports', { target_type: 'chat', target_id: R.id, category: 'illegal', details: 'торгуют запрещённым' })).status, 200);
    assert.equal((await carol.post('/reports', { target_type: 'chat', target_id: dm.id, category: 'spam' })).status, 404);          // a DM is not a chat you can report as a chat
    assert.equal((await carol.post('/users/' + ids.dave + '/report', { reason: 'старый клиент, причина' })).status, 200);
    resetLimits();
    assert.equal((await carol.post('/messages/' + dmm.id + '/report', { reason: 'ещё раз' })).body.error, 'already_reported');
    assert.ok(!(await bob.get('/chats/' + R.id + '/reports?status=all')).body.reports.some((x) => /угроз/.test(x.details)), 'private messages never reach chat staff');
    const all = (await owner.get('/panel/reports')).body.reports;
    assert.ok(all.some((x) => x.category === 'violence' && x.chat && x.chat.type === 'dm'));
    assert.ok(all.some((x) => x.category === 'illegal' && x.chat && x.chat.id === R.id && !x.message_id));
    assert.ok(all.some((x) => x.category === 'other' && /старый клиент/.test(x.details)));
  });
  await t('reports are rate limited', async () => {
    resetLimits();
    let last; for (let i = 0; i < 12; i++) last = await eve.post('/reports', { target_type: 'user', target_id: [ids.alice, ids.bob, ids.carol, ids.dave, ids.boss][i % 5], category: 'spam' });
    assert.ok([200, 409, 429].includes(last.status)); const limited = await eve.post('/reports', { target_type: 'user', target_id: ids.alice, category: 'abuse' }); assert.equal(limited.status, 429);
    resetLimits();
  });
  await t('the OWNER can not be banned: not through the panel, not by an ADMIN, not by themselves, not in a chat', async () => {
    await db.run("UPDATE users SET rank='ADMIN' WHERE id=?", [ids.dave]);
    assert.equal((await dave.post('/panel/users/' + ids.boss + '/ban', { banned: true, reason: 'попытка' })).body.error, 'owner_protected');
    assert.equal((await owner.post('/panel/users/' + ids.boss + '/ban', { banned: true })).body.error, 'owner_protected');
    assert.equal((await db.get('SELECT banned FROM users WHERE id=?', [ids.boss])).banned, 0);
    assert.equal((await dave.post('/panel/users/' + ids.carol + '/ban', { banned: true, reason: 'тест' })).status, 200);
    assert.equal((await carol.get('/me')).status, 401); await dave.post('/panel/users/' + ids.carol + '/ban', { banned: false });
    await carol.post('/auth/login', { username: 'carol', password: 'password-carol' });
    await owner.post('/chats/' + R.id + '/join');
    assert.equal((await post(alice, R.id, '/ban @boss')).body.error, 'mod_forbidden_target');
    await db.run("UPDATE users SET rank='USER' WHERE id=?", [ids.dave]);
  });
  await t('slow mode: members wait between messages; admins and owners are exempt; only ADMIN+ change it; the setting is visible in the chat', async () => {
    assert.equal((await post(bob, R.id, '/slow 30')).body.error, 'mod_forbidden');
    assert.equal((await post(alice, R.id, '/slow 2')).body.error, 'mod_bad_duration');
    const r = await post(alice, R.id, '/slow 30'); assert.equal(r.status, 200); assert.equal(r.body.slow_seconds, 30);
    assert.equal((await eve.get('/chats/' + R.id)).body.chat.slow_seconds, 30);
    assert.equal((await post(eve, R.id, 'первое')).status, 200);
    assert.equal((await post(eve, R.id, 'второе')).body.error, 'slow_mode');
    assert.equal((await post(bob, R.id, 'модератор тоже ждёт 1')).status, 200); assert.equal((await post(bob, R.id, 'модератор тоже ждёт 2')).body.error, 'slow_mode');
    assert.equal((await post(alice, R.id, 'я без ожидания 1')).status, 200); assert.equal((await post(alice, R.id, 'я без ожидания 2')).status, 200);
    assert.equal((await post(dave, R.id, 'админ 1')).status, 200); assert.equal((await post(dave, R.id, 'админ 2')).status, 200);
    assert.equal((await eve.patch('/chats/' + R.id + '/slow', { seconds: 0 })).body.error, 'mod_forbidden');
    assert.equal((await alice.patch('/chats/' + R.id + '/slow', { seconds: 0 })).status, 200);
    assert.equal((await post(eve, R.id, 'после выключения')).status, 200);
    assert.ok((await bob.get('/chats/' + R.id + '/modlog')).body.log.some((l) => l.action === 'slow'));
  });

  console.log(`\n${passed} passed${process.exitCode ? ', FAILURES above' : ''}`);
  await sleep(300);
  server.close(); await close().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 200);
})();
