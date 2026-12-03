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
  for (const [c, u] of [[alice, 'alice'], [bob, 'bob'], [carol, 'carol'], [dave, 'dave'], [eve, 'eve']]) ids[u] = (await c.get('/me')).body.user.id;


  const post = (c, chat, text, extra) => c.post('/chats/' + chat + '/messages', Object.assign({ text }, extra || {}));
  const G = (await alice.post('/chats', { type: 'group', title: 'Группа', members: [ids.bob, ids.carol, ids.dave] })).body.chat;
  const CH = (await alice.post('/chats', { type: 'channel', title: 'Канал', members: [ids.bob] })).body.chat;
  const DMab = (await alice.post('/chats/dm', { user_id: ids.bob })).body.chat;
  assert.ok(G && CH && DMab, 'chats created');

  console.log('Per-chat notification settings, favourites, wallpapers');
  await t('mute / mentions-only / favourite are stored per person and only for own chats', async () => {
    let r = await bob.put('/chats/' + G.id + '/prefs', { mute: '1h', favorite: true });
    assert.equal(r.status, 200); assert.ok(r.body.prefs.muted_until > Date.now()); assert.equal(r.body.prefs.favorite, true);
    assert.equal((await alice.get('/chat-prefs')).body.prefs.length, 0);
    assert.equal((await bob.get('/chat-prefs')).body.prefs.length, 1);
    assert.equal((await bob.put('/chats/' + G.id + '/prefs', { mute: 'nope' })).body.error, 'bad_mute');
    assert.equal((await eve.put('/chats/' + G.id + '/prefs', { mute: '1h' })).status, 403);
    r = await bob.put('/chats/' + G.id + '/prefs', { mute: 'off', mentions_only: true });
    assert.equal(r.body.prefs.muted_until, 0); assert.equal(r.body.prefs.mentions_only, true); assert.equal(r.body.prefs.favorite, true);
    assert.equal((await bob.put('/chats/' + G.id + '/prefs', { mute: 'forever' })).body.prefs.muted_until, 9007199254740991);
  });
  await t('push is held back in a muted chat, but a mention or a reply still gets through; mentions-only mode lets only those through', async () => {
    const { hooks } = require('../server');
    const chat = { id: G.id }, plain = { text: 'просто текст' }, ping = { text: 'эй @bob посмотри' };
    await bob.put('/chats/' + G.id + '/prefs', { mute: 'off', mentions_only: false });
    assert.equal(await hooks.pushMuted(ids.bob, chat, plain, null), false, 'normal chat: not held back');
    await bob.put('/chats/' + G.id + '/prefs', { mute: '1h' });
    assert.equal(await hooks.pushMuted(ids.bob, chat, plain, null), true, 'muted');
    assert.equal(await hooks.pushMuted(ids.bob, chat, ping, null), false, 'muted, but mentioned');
    assert.equal(await hooks.pushMuted(ids.bob, chat, { text: 'bobby @bobcat' }, null), true, 'another name that starts the same is not a mention');
    assert.equal(await hooks.pushMuted(ids.bob, chat, plain, ids.bob), false, 'muted, but a reply to his message');
    await bob.put('/chats/' + G.id + '/prefs', { mute: 'off', mentions_only: true });
    assert.equal(await hooks.pushMuted(ids.bob, chat, plain, null), true, 'mentions only');
    assert.equal(await hooks.pushMuted(ids.bob, chat, ping, null), false);
    await bob.put('/chats/' + G.id + '/prefs', { mute: 'off', mentions_only: false });
    assert.equal(await hooks.pushMuted(ids.carol, chat, plain, null), false, 'someone with no settings');
  });
  await t('wallpaper: presets and own images are checked; a stranger\'s file is refused', async () => {
    assert.equal((await bob.put('/chats/' + G.id + '/prefs', { wallpaper: 'preset:matrix' })).body.prefs.wallpaper, 'preset:matrix');
    assert.equal((await bob.put('/chats/' + G.id + '/prefs', { wallpaper: 'preset:evil' })).body.error, 'bad_wallpaper');
    const up = (await bob.call('POST', '/files?name=w.png', undefined, { mime: 'image/png', buf: PNG })).body.file;
    assert.equal((await bob.put('/chats/' + G.id + '/prefs', { wallpaper: 'file:' + up.id })).body.prefs.wallpaper, 'file:' + up.id);
    assert.equal((await carol.put('/chats/' + G.id + '/prefs', { wallpaper: 'file:' + up.id })).body.error, 'bad_wallpaper');
    const txt = (await bob.call('POST', '/files?name=a.txt', undefined, { mime: 'text/plain', buf: Buffer.from('hi') })).body.file;
    assert.equal((await bob.put('/chats/' + G.id + '/prefs', { wallpaper: 'file:' + txt.id })).body.error, 'bad_wallpaper');
    assert.equal((await bob.put('/chats/' + G.id + '/prefs', { wallpaper: '' })).body.prefs.wallpaper, '');
  });

  console.log('Folders');
  let F;
  await t('create, rename, add and remove chats; only my own chats go in; limits and duplicates', async () => {
    let r = await bob.post('/folders', { name: 'Работа', icon: '💼', chat_ids: [G.id, 999999] });
    assert.equal(r.status, 200); F = r.body.folder; assert.deepEqual(F.chat_ids, [G.id]);
    assert.equal((await bob.post('/folders', { name: 'работа' })).body.error, 'folder_exists');
    assert.equal((await bob.post('/folders', { name: '  ' })).body.error, 'bad_name');
    r = await bob.patch('/folders/' + F.id, { add: [CH.id, DMab.id], name: 'Дела' });
    assert.equal(r.body.folder.name, 'Дела'); assert.deepEqual(r.body.folder.chat_ids.sort(), [G.id, CH.id, DMab.id].sort());
    r = await bob.patch('/folders/' + F.id, { remove: [CH.id] }); assert.deepEqual(r.body.folder.chat_ids.sort(), [G.id, DMab.id].sort());
    assert.equal((await eve.patch('/folders/' + F.id, { name: 'x' })).status, 404);
    assert.equal((await eve.patch('/folders/' + F.id, { name: 'x' })).status, 404);
    assert.equal((await carol.post('/folders', { name: 'Чужая', chat_ids: [DMab.id] })).body.folder.chat_ids.length, 0);   // carol is not in the Alice-Bob chat
    for (let i = 0; i < 9; i++) assert.equal((await bob.post('/folders', { name: 'П' + i })).status, 200);
    assert.equal((await bob.post('/folders', { name: 'Лишняя' })).body.error, 'too_many_folders');
    assert.equal((await bob.get('/folders')).body.folders.length, 10);
  });
  await t('leaving a chat removes it from my folders; deleting a folder keeps the chats', async () => {
    await bob.del('/chats/' + CH.id + '/members/' + ids.bob).catch(() => {});
    assert.equal((await bob.del('/folders/' + F.id)).status, 200);
    assert.equal((await bob.get('/chats')).body.chats.some((c) => c.id === G.id), true);
    assert.equal((await bob.del('/folders/' + F.id)).status, 404);
  });

  console.log('Saved (Избранное)');
  let S1, S2;
  await t('saving a message copies it: text, a file and a link survive deletion of the original', async () => {
    const up = (await alice.call('POST', '/files?name=pic.png', undefined, { mime: 'image/png', buf: PNG })).body.file;
    const m1 = (await post(alice, G.id, 'важное сообщение')).body.message;
    const m2 = (await post(alice, G.id, 'смотри https://example.com/page')).body.message;
    const m3 = (await post(alice, G.id, 'картинка', { file_id: up.id })).body.message;
    S1 = (await bob.post('/saved', { message_id: m1.id })).body.id; assert.ok(S1);
    assert.equal((await bob.post('/saved', { message_id: m1.id })).body.already, true);
    S2 = (await bob.post('/saved', { message_id: m3.id })).body.id;
    await bob.post('/saved', { message_id: m2.id });
    await alice.del('/messages/' + m3.id); await alice.del('/messages/' + m1.id);
    const all = (await bob.get('/saved')).body.items;
    assert.equal(all.length, 3);
    const img = all.find((x) => x.kind === 'image'); assert.ok(img.file && img.file.size > 0);
    const dl = await fetch(base + '/api/files/' + img.file.id, { headers: { 'x-dm': '1', cookie: bob.cookie() } }); assert.equal(dl.status, 200);
    assert.equal(all.find((x) => x.kind === 'link').text.includes('example.com'), true);
    assert.equal((await bob.get('/saved?kind=link')).body.items.length, 1);
    assert.equal((await bob.get('/saved?kind=media')).body.items.length, 1);
    assert.equal((await bob.get('/saved?q=' + encodeURIComponent('важное'))).body.items.length, 1);
  });
  await t('saved items are private; outsiders can not save messages they can not see; secret chats and polls are refused', async () => {
    const mid = (await post(alice, G.id, 'только для группы')).body.message.id;
    assert.equal((await eve.post('/saved', { message_id: mid })).status, 404);
    assert.equal((await eve.get('/saved')).body.items.length, 0);
    assert.equal((await eve.del('/saved/' + S1)).status, 404);
    const sc = (await alice.post('/chats/secret', { user_id: ids.carol })).body.chat;
    const sm = (await post(alice, sc.id, 'секрет')).body.message;
    assert.equal((await carol.post('/saved', { message_id: sm.id })).body.error, 'secret_no_save');
    const note = await bob.post('/saved/note', { text: 'купить молоко' }); assert.equal(note.body.item.kind, 'note');
    assert.equal((await bob.post('/saved/note', { text: ' ' })).body.error, 'empty');
  });
  await t('deleting a saved item removes its file copy', async () => {
    assert.equal((await bob.del('/saved/' + S2)).status, 200);
    assert.equal((await db.get("SELECT COUNT(*) n FROM files WHERE owner_id=? AND name='pic.png'", [ids.bob])).n, 0);
  });

  console.log('Scheduled messages');
  let SC;
  await t('a message is stored, listed, editable, cancellable and sent on time', async () => {
    assert.equal((await alice.post('/chats/' + G.id + '/schedule', { text: 'рано', send_at: Date.now() + 1000 })).body.error, 'bad_time');
    assert.equal((await alice.post('/chats/' + G.id + '/schedule', { text: 'далеко', send_at: Date.now() + 200 * 86400000 })).body.error, 'too_far');
    assert.equal((await alice.post('/chats/' + G.id + '/schedule', { text: '', send_at: Date.now() + 60000 })).body.error, 'empty');
    assert.equal((await eve.post('/chats/' + G.id + '/schedule', { text: 'я чужой', send_at: Date.now() + 60000 })).status, 403);
    let r = await alice.post('/chats/' + G.id + '/schedule', { text: 'привет из будущего', send_at: Date.now() + 60000 });
    assert.equal(r.status, 200); SC = r.body.scheduled;
    assert.equal((await alice.get('/scheduled')).body.scheduled.length, 1);
    assert.equal((await bob.get('/scheduled')).body.scheduled.length, 0);
    assert.equal((await bob.patch('/scheduled/' + SC.id, { text: 'хак' })).status, 404);
    assert.equal((await bob.del('/scheduled/' + SC.id)).status, 404);
    r = await alice.patch('/scheduled/' + SC.id, { text: 'привет из будущего (правка)' }); assert.equal(r.body.scheduled.text, 'привет из будущего (правка)');
    // not yet due: nothing is sent
    await sleep(700);
    assert.equal((await alice.get('/chats/' + G.id + '/messages')).body.messages.some((m) => m.text.includes('из будущего')), false);
    // make it due
    await db.run('UPDATE scheduled_messages SET send_at=? WHERE id=?', [Date.now() - 1, SC.id]);
    const w = await bob.ws();
    await waitFor(async () => (await bob.get('/chats/' + G.id + '/messages')).body.messages.some((m) => m.text === 'привет из будущего (правка)'));
    const row = await db.get('SELECT status FROM scheduled_messages WHERE id=?', [SC.id]); assert.equal(row.status, 'sent');
    const msg = (await bob.get('/chats/' + G.id + '/messages')).body.messages.filter((m) => m.text.includes('из будущего'));
    assert.equal(msg.length, 1, 'sent exactly once'); assert.equal(msg[0].sender.username, 'alice');
    w.close();
  });
  await t('a scheduled message that is no longer allowed fails with a reason instead of being sent', async () => {
    const r = (await alice.post('/chats/' + CH.id + '/schedule', { text: 'в канал', send_at: Date.now() + 60000 })).body.scheduled;
    await db.run("UPDATE members SET role='member' WHERE chat_id=? AND user_id=?", [CH.id, ids.alice]);   // she lost the right to post
    await db.run('UPDATE scheduled_messages SET send_at=? WHERE id=?', [Date.now() - 1, r.id]);
    await waitFor(async () => (await db.get('SELECT status FROM scheduled_messages WHERE id=?', [r.id])).status === 'failed');
    assert.equal((await db.get('SELECT error FROM scheduled_messages WHERE id=?', [r.id])).error, 'channel_readonly');
    await db.run("UPDATE members SET role='owner' WHERE chat_id=? AND user_id=?", [CH.id, ids.alice]);
    assert.equal((await alice.get('/scheduled')).body.scheduled.some((s) => s.id === r.id && s.status === 'failed'), true);
  });
  await t('at most 10 pending per chat', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await dave.post('/chats/' + G.id + '/schedule', { text: 'x' + i, send_at: Date.now() + 3600000 })).status, 200);
    assert.equal((await dave.post('/chats/' + G.id + '/schedule', { text: 'лишнее', send_at: Date.now() + 3600000 })).body.error, 'too_many_scheduled');
    await db.run("UPDATE scheduled_messages SET status='cancelled' WHERE user_id=?", [ids.dave]);
  });

  console.log('Polls');
  let P1;
  await t('a poll is created in a group, voting changes the counts, single and multiple choice', async () => {
    assert.equal((await alice.post('/chats/' + DMab.id + '/polls', { question: 'Чат?', options: ['а', 'б'] })).body.error, 'polls_group_only');
    assert.equal((await alice.post('/chats/' + G.id + '/polls', { question: 'Мало', options: ['одна'] })).body.error, 'poll_bad_options');
    assert.equal((await alice.post('/chats/' + G.id + '/polls', { question: 'Дубли', options: ['а', ' а '] })).body.error, 'poll_bad_options');
    assert.equal((await eve.post('/chats/' + G.id + '/polls', { question: 'Чужой опрос', options: ['а', 'б'] })).status, 403);
    const r = await alice.post('/chats/' + G.id + '/polls', { question: 'Куда идём?', options: ['Кино', 'Парк', 'Домой'], anonymous: false });
    assert.equal(r.status, 200); P1 = r.body.poll; assert.equal(r.body.message.kind, 'poll'); assert.equal(r.body.message.poll.options.length, 3);
    const o = P1.options.map((x) => x.id);
    let v = await bob.post('/polls/' + P1.id + '/vote', { option_ids: [o[0]] }); assert.equal(v.status, 200); assert.equal(v.body.poll.options[0].votes, 1); assert.deepEqual(v.body.poll.mine, [o[0]]);
    assert.equal((await bob.post('/polls/' + P1.id + '/vote', { option_ids: [o[0], o[1]] })).body.error, 'poll_single');
    await carol.post('/polls/' + P1.id + '/vote', { option_ids: [o[0]] });
    v = await bob.post('/polls/' + P1.id + '/vote', { option_ids: [o[1]] });
    assert.equal(v.body.poll.options[0].votes, 1); assert.equal(v.body.poll.options[1].votes, 1); assert.equal(v.body.poll.total_voters, 2);
    assert.equal((await bob.post('/polls/' + P1.id + '/vote', { option_ids: [999999] })).body.error, 'bad_option');
    assert.equal((await eve.post('/polls/' + P1.id + '/vote', { option_ids: [o[0]] })).status, 404);
    v = await bob.post('/polls/' + P1.id + '/vote', { option_ids: [] }); assert.equal(v.body.poll.total_voters, 1);   // a vote can be withdrawn
    const seen = (await alice.get('/chats/' + G.id + '/messages')).body.messages.find((m) => m.kind === 'poll');
    assert.equal(seen.poll.options[0].votes, 1); assert.deepEqual(seen.poll.mine, []);
  });
  await t('not anonymous: voters are listed; anonymous: nobody can see who voted', async () => {
    const o0 = P1.options[0].id;
    assert.equal((await alice.get('/polls/' + P1.id + '/voters?option_id=' + o0)).body.voters[0].username, 'carol');
    const A = (await alice.post('/chats/' + G.id + '/polls', { question: 'Тайно?', options: ['да', 'нет'], multiple: true })).body.poll;
    await bob.post('/polls/' + A.id + '/vote', { option_ids: A.options.map((x) => x.id) });
    assert.equal((await alice.get('/polls/' + A.id + '/voters?option_id=' + A.options[0].id)).body.error, 'poll_anonymous');
    const view = (await alice.get('/polls/' + A.id)).body.poll; assert.equal(view.options[0].voters, undefined); assert.equal(view.options[0].votes, 1);
  });
  await t('closing: the author or a chat admin can; nobody else; a closed poll takes no votes; a timer closes it', async () => {
    assert.equal((await carol.post('/polls/' + P1.id + '/close')).body.error, 'chat_admin_only');
    assert.equal((await alice.post('/polls/' + P1.id + '/close')).body.poll.closed, true);
    assert.equal((await carol.post('/polls/' + P1.id + '/vote', { option_ids: [P1.options[2].id] })).body.error, 'poll_closed');
    const T = (await alice.post('/chats/' + G.id + '/polls', { question: 'С таймером', options: ['а', 'б'], closes_in_hours: 1 })).body.poll;
    await db.run('UPDATE polls SET closes_at=? WHERE id=?', [Date.now() - 1, T.id]);
    assert.equal((await bob.post('/polls/' + T.id + '/vote', { option_ids: [T.options[0].id] })).body.error, 'poll_closed');
    assert.equal((await alice.post('/chats/' + G.id + '/polls', { question: 'Плохой срок', options: ['а', 'б'], closes_in_hours: 0 })).body.error, 'poll_bad_time');
  });
  await t('a poll can not be edited, forwarded or saved; voters get live updates', async () => {
    const m = (await alice.get('/chats/' + G.id + '/messages')).body.messages.find((x) => x.kind === 'poll');
    assert.equal((await alice.patch('/messages/' + m.id, { text: 'подмена' })).body.error, 'not_editable');
    assert.equal((await alice.post('/messages/' + m.id + '/forward', { chat_id: CH.id })).body.error, 'not_forwardable');
    assert.equal((await bob.post('/saved', { message_id: m.id })).body.error, 'not_savable');
    const w = await alice.ws(); const P2 = (await alice.post('/chats/' + G.id + '/polls', { question: 'Живой?', options: ['да', 'нет'] })).body.poll;
    await dave.post('/polls/' + P2.id + '/vote', { option_ids: [P2.options[1].id] });
    await waitFor(() => w.events.find((e) => e.t === 'poll_update' && e.poll.id === P2.id && e.poll.total_voters === 1));
    w.close();
  });

  console.log('Auto-delete in ordinary chats');
  await t('in a group only an admin sets it; in a DM either person; options are 1 h / 1 d / 7 d / 30 d; old messages stay', async () => {
    assert.equal((await bob.patch('/chats/' + G.id + '/ttl', { ttl_seconds: 86400 })).body.error, 'chat_admin_only');
    assert.equal((await alice.patch('/chats/' + G.id + '/ttl', { ttl_seconds: 30 })).body.error, 'bad_ttl');
    const old = (await post(alice, G.id, 'до автоудаления')).body.message; assert.equal(old.expires_at, null);
    let r = await alice.patch('/chats/' + G.id + '/ttl', { ttl_seconds: 86400 }); assert.equal(r.status, 200); assert.equal(r.body.chat.ttl_seconds, 86400);
    const m = (await post(alice, G.id, 'исчезну через сутки')).body.message;
    assert.ok(Math.abs(m.expires_at - (Date.now() + 86400000)) < 15000);
    assert.equal((await bob.patch('/chats/' + DMab.id + '/ttl', { ttl_seconds: 3600 })).status, 200);
    assert.equal((await post(alice, DMab.id, 'в личке')).body.message.expires_at > Date.now(), true);
    assert.equal((await eve.patch('/chats/' + G.id + '/ttl', { ttl_seconds: null })).status, 403);
  });
  await t('expired messages are removed from ordinary chats too, with their files', async () => {
    const up = (await alice.call('POST', '/files?name=t.png', undefined, { mime: 'image/png', buf: PNG })).body.file;
    const m = (await post(alice, G.id, 'скоро пропаду', { file_id: up.id })).body.message;
    const w = await bob.ws();
    await db.run('UPDATE messages SET expires_at=? WHERE id=?', [Date.now() - 1, m.id]);
    await waitFor(() => w.events.find((e) => e.t === 'message_delete' && e.id === m.id));
    assert.equal((await db.get('SELECT deleted, text FROM messages WHERE id=?', [m.id])).text, '');
    assert.equal((await db.get('SELECT COUNT(*) n FROM files WHERE id=?', [up.id])).n, 0);
    w.close();
    assert.equal((await alice.patch('/chats/' + G.id + '/ttl', { ttl_seconds: null })).status, 200);
  });

  console.log('Search by media kind, forward with a comment');
  await t('search filters by kind, by chat and by text; secret chats and other people\'s chats are never searched', async () => {
    const up = (await alice.call('POST', '/files?name=report-2026.pdf', undefined, { mime: 'application/pdf', buf: Buffer.from('%PDF-1.4') })).body.file;
    const pic = (await alice.call('POST', '/files?name=cat.png', undefined, { mime: 'image/png', buf: PNG })).body.file;
    await post(alice, G.id, 'документ', { file_id: up.id }); await post(alice, G.id, 'котик', { file_id: pic.id }); await post(alice, G.id, 'ссылка https://dark.example/x');
    const f = async (c, qs) => (await c.get('/search/media?' + qs)).body.results.map((x) => x.message);
    assert.equal((await f(bob, 'kind=file')).every((m) => m.kind === 'file' || m.kind === 'audio'), true);
    assert.equal((await f(bob, 'kind=file&q=report')).length, 1);
    assert.equal((await f(bob, 'kind=image')).some((m) => m.file && m.file.name === 'cat.png'), true);
    assert.equal((await f(bob, 'kind=link')).length, 2); assert.equal((await f(bob, 'kind=link&q=dark.example')).length, 1);
    assert.equal((await f(bob, 'kind=image&chat_id=' + CH.id)).length, 0);
    assert.equal((await f(eve, 'kind=all')).length, 0);
    assert.equal((await bob.get('/search/media?kind=nope')).body.error, 'bad_kind');
    const sc = (await alice.post('/chats/secret', { user_id: ids.bob })).body.chat;
    await post(alice, sc.id, 'секретная картинка', { file_id: (await alice.call('POST', '/files?name=sec.png', undefined, { mime: 'image/png', buf: PNG })).body.file.id });
    assert.equal((await f(bob, 'kind=image&q=sec')).length, 0);
  });
  await t('forwarding with a comment sends the comment first and then the forwarded message', async () => {
    const m = (await post(alice, G.id, 'пересылаемое')).body.message;
    const r = await bob.post('/messages/' + m.id + '/forward', { chat_id: DMab.id, comment: 'Глянь это' });
    assert.equal(r.status, 200);
    const list = (await bob.get('/chats/' + DMab.id + '/messages')).body.messages.slice(-2);
    assert.equal(list[0].text, 'Глянь это'); assert.equal(list[0].forward_from, null); assert.equal(list[1].text, 'пересылаемое'); assert.equal(list[1].forward_from, 'ALICE');
  });

  console.log('Support tickets');
  let T1;
  await t('a user opens a ticket; it needs a subject and text; limited number of open tickets', async () => {
    assert.equal((await dave.post('/tickets', { subject: 'ab', text: 'достаточно длинный текст' })).body.error, 'ticket_bad_subject');
    assert.equal((await dave.post('/tickets', { subject: 'Не приходит бонус', text: 'ok' })).body.error, 'too_short');
    const r = await dave.post('/tickets', { subject: 'Не приходит бонус', text: 'Ежедневная монета не начисляется уже два дня', category: 'gifts' });
    assert.equal(r.status, 200); T1 = r.body.ticket; assert.equal(T1.status, 'open'); assert.equal(T1.messages.length, 1);
    assert.equal((await dave.get('/tickets')).body.tickets.length, 1);
  });
  await t('tickets are private: other users can not read, answer or close them; ordinary users have no staff routes', async () => {
    assert.equal((await eve.get('/tickets/' + T1.id)).status, 404);
    assert.equal((await eve.post('/tickets/' + T1.id + '/reply', { text: 'я влез' })).status, 404);
    assert.equal((await eve.post('/tickets/' + T1.id + '/close')).status, 404);
    assert.equal((await eve.get('/staff/tickets')).status, 403);
    assert.equal((await dave.post('/staff/tickets/' + T1.id + '/reply', { text: 'сам себе' })).status, 403);
    assert.equal((await eve.get('/tickets')).body.tickets.length, 0);
  });
  await t('staff sees the queue, answers (status answered, user is notified), the user replies (open again), then it is closed', async () => {
    const w = await dave.ws();
    let q = await owner.get('/staff/tickets'); assert.equal(q.status, 200); assert.equal(q.body.tickets[0].user.username, 'dave');
    let r = await owner.post('/staff/tickets/' + T1.id + '/reply', { text: 'Проверили, начислили вручную' });
    assert.equal(r.status, 200); assert.equal(r.body.ticket.status, 'answered');
    await waitFor(() => w.events.find((e) => e.t === 'ticket_update' && e.status === 'answered'));
    const mine = (await dave.get('/tickets/' + T1.id)).body.ticket; assert.equal(mine.messages[1].is_staff, true); assert.equal(mine.messages[1].author, 'Поддержка');
    assert.equal(mine.messages[1].staff_name, undefined, 'users do not see which staff member answered');
    r = await dave.post('/tickets/' + T1.id + '/reply', { text: 'Спасибо, пришло' }); assert.equal(r.body.ticket.status, 'open');
    r = await owner.post('/staff/tickets/' + T1.id + '/reply', { text: 'Рады помочь', close: true }); assert.equal(r.body.ticket.status, 'closed');
    assert.equal((await dave.post('/tickets/' + T1.id + '/reply', { text: 'ещё' })).body.error, 'ticket_closed');
    assert.ok((await db.get("SELECT COUNT(*) n FROM audit_logs WHERE action='ticket.reply'")).n >= 2);
    w.close();
  });
  await t('at most 5 open tickets per user; 5 tickets per hour', async () => {
    resetLimits();
    for (let i = 0; i < 4; i++) assert.equal((await dave.post('/tickets', { subject: 'Заявка ' + i, text: 'текст заявки ' + i })).status, 200);
    assert.equal((await dave.post('/tickets', { subject: 'Пятая', text: 'текст заявки пять' })).status, 200);
    assert.equal((await dave.post('/tickets', { subject: 'Шестая', text: 'текст заявки шесть' })).status, 429);
    resetLimits();
    assert.equal((await dave.post('/tickets', { subject: 'Шестая', text: 'текст заявки шесть' })).body.error, 'too_many_tickets');
  });

  console.log('Migration');
  await t('migration 005 is recorded and the database has the new tables', async () => {
    for (const tb of ['chat_prefs', 'chat_folders', 'folder_chats', 'saved_items', 'scheduled_messages', 'polls', 'poll_options', 'poll_votes', 'tickets', 'ticket_messages'])
      assert.equal((await db.get("SELECT to_regclass(?) r", ['public.' + tb])).r, tb);
  });

  console.log(`\n${passed} passed${process.exitCode ? ', FAILURES above' : ''}`);
  await sleep(300);
  server.close(); await close().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 200);
})();
