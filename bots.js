'use strict';
// Bots, in the style of the Telegram Bot API.
//
// A person creates a bot in the app (Profile > My bots) and gets a token ONCE. A program that knows the token talks to
//   https://<server>/bot-api/<token>/<method>
// using getMe, getUpdates (long polling), sendMessage, editMessageText, deleteMessage and setMyCommands.
// A bot is a normal user row with is_bot = TRUE. It can not sign in (no password), has no coins and can not receive gifts or calls.
// Like Telegram's default "privacy mode": in groups a bot only sees commands (/something), @mentions of itself and replies to its own messages.

const crypto = require('crypto');
const { EventEmitter } = require('events');

const MAX_BOTS_PER_USER = 5;
const UPDATE_KEEP_MS = 24 * 3600000;
const QUEUE_MAX = 1000;
const BOT_USERNAME = /^[a-z0-9_]{2,21}bot$/;

module.exports = function bots(ctx) {
  const { app, db, router, limited, getUser, sendTo, toId, now, hooks, P, userPub, createMessage, sendBlock, memberRow, chatMemberIds, msgOut, envNum } = ctx;
  const { Biz, route } = hooks;
  const wake = new EventEmitter(); wake.setMaxListeners(0);
  const polling = new Map();            // bot id -> active getUpdates request

  const cleanCmds = (arr) => {
    if (!Array.isArray(arr) || arr.length > 30) throw new Biz('bad_commands', 400);
    return arr.map((c) => {
      const command = String((c && c.command) || '').replace(/^\//, '').toLowerCase();
      const description = String((c && c.description) || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100);
      if (!/^[a-z0-9_]{1,32}$/.test(command) || !description) throw new Biz('bad_commands', 400);
      return { command, description };
    });
  };
  const botOut = (u, b) => ({ id: u.id, username: u.username, display_name: u.display_name, description: b.description, commands: b.commands || [], created_at: b.created_at, has_avatar: !!u.avatar_file });

  /* ------------------------------------------------------------ owner API (cookie / bearer session) */
  router.get('/bots', route(async (req, res) => {
    const rows = await db.all('SELECT b.*, b.user_id AS id, u.username, u.display_name, u.avatar_file FROM bots b JOIN users u ON u.id=b.user_id WHERE b.owner_id=? AND u.banned=0 ORDER BY b.created_at', [req.user.id]);
    res.json({ bots: rows.map((r) => botOut(r, r)), max: MAX_BOTS_PER_USER });
  }));

  const newToken = (botId) => botId + ':' + P.randomToken(24);

  router.post('/bots', route(async (req, res) => {
    const b = req.body || {};
    const username = String(b.username || '').trim().toLowerCase().replace(/^@/, '');
    const name = String(b.name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 40);
    const description = String(b.description || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
    if (!BOT_USERNAME.test(username)) throw new Biz('bad_bot_username', 400);     // must end with "bot"
    if (!name) throw new Biz('bad_name', 400);
    if (limited('mkbot:' + req.user.id, 10, 3600000)) throw new Biz('rate_limited', 429);
    if ((await db.get('SELECT COUNT(*) n FROM bots b JOIN users u ON u.id=b.user_id WHERE b.owner_id=? AND u.banned=0', [req.user.id])).n >= MAX_BOTS_PER_USER) throw new Biz('too_many_bots', 409);
    if (await db.get('SELECT 1 FROM users WHERE lower(username)=?', [username]) || await db.get('SELECT 1 FROM chats WHERE handle=?', [username])) throw new Biz('username_taken', 409);
    let token, bot;
    try {
      bot = await db.tx(async (q) => {
        // random, never-disclosed secrets: the account can not be signed in to
        const ph = P.hashSecret(crypto.randomBytes(32).toString('hex')), rh = P.hashSecret(crypto.randomBytes(32).toString('hex'));
        const u = await q.get('INSERT INTO users(username,display_name,bio,pass_hash,pass_salt,recovery_hash,recovery_salt,rank,created_at,last_seen,coins,is_bot) VALUES(?,?,?,?,?,?,?,?,?,?,0,TRUE) RETURNING *',
          [username, name, description, ph.hash, ph.salt, rh.hash, rh.salt, 'USER', now(), now()]);
        token = newToken(u.id);
        await q.run('INSERT INTO bots(user_id,owner_id,token_hash,description,created_at) VALUES(?,?,?,?,?)', [u.id, req.user.id, P.sha256(token), description, now()]);
        return u;
      });
    } catch (e) { if (e.code === '23505') throw new Biz('username_taken', 409); throw e; }
    hooks.event && hooks.event(req.user.id, 'bot');
    res.json({ bot: botOut(bot, { description, commands: [], created_at: now() }), token, note: 'Токен показан один раз. Никому его не отдавай.' });
  }));

  async function myBot(req) {
    const id = toId(req.params.id);
    const r = id && await db.get('SELECT b.*, b.user_id AS id, u.username, u.display_name, u.avatar_file FROM bots b JOIN users u ON u.id=b.user_id WHERE b.user_id=? AND b.owner_id=? AND u.banned=0', [id, req.user.id]);
    if (!r) throw new Biz('not_found', 404);
    return r;
  }
  router.patch('/bots/:id', route(async (req, res) => {
    const r = await myBot(req), b = req.body || {};
    if (b.name !== undefined) { const n = String(b.name).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 40); if (!n) throw new Biz('bad_name', 400); await db.run('UPDATE users SET display_name=? WHERE id=?', [n, r.user_id]); }
    if (b.description !== undefined) { const d = String(b.description).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200); await db.run('UPDATE bots SET description=? WHERE user_id=?', [d, r.user_id]); await db.run('UPDATE users SET bio=? WHERE id=?', [d, r.user_id]); }
    if (b.commands !== undefined) await db.run('UPDATE bots SET commands=?::jsonb WHERE user_id=?', [JSON.stringify(cleanCmds(b.commands)), r.user_id]);
    const nr = await db.get('SELECT b.*, b.user_id AS id, u.username, u.display_name, u.avatar_file FROM bots b JOIN users u ON u.id=b.user_id WHERE b.user_id=?', [r.user_id]);
    res.json({ bot: botOut(nr, nr) });
  }));
  // A new token makes the old one stop working at once.
  router.post('/bots/:id/token', route(async (req, res) => {
    const r = await myBot(req);
    const token = newToken(r.user_id);
    await db.run('UPDATE bots SET token_hash=? WHERE user_id=?', [P.sha256(token), r.user_id]);
    res.json({ token, note: 'Старый токен больше не работает.' });
  }));
  // The account stays (its old messages must keep a sender) but is disabled, hidden and leaves every chat.
  router.delete('/bots/:id', route(async (req, res) => {
    const r = await myBot(req);
    await db.tx(async (q) => {
      await q.run('UPDATE users SET banned=1, ban_reason=? WHERE id=?', ['bot deleted', r.user_id]);
      await q.run('UPDATE bots SET token_hash=? WHERE user_id=?', ['deleted:' + crypto.randomBytes(16).toString('hex'), r.user_id]);
      await q.run('DELETE FROM bot_updates WHERE bot_id=?', [r.user_id]);
      await q.run('DELETE FROM members WHERE user_id=?', [r.user_id]);
    });
    res.json({ ok: true });
  }));

  // Bots of a chat, with their commands, for the "/" menu in the app.
  hooks.botsInChat = async (chatId) => {
    const rows = await db.all('SELECT b.commands, u.id, u.username, u.display_name FROM members m JOIN bots b ON b.user_id=m.user_id JOIN users u ON u.id=m.user_id WHERE m.chat_id=? AND u.banned=0', [chatId]);
    return rows.map((r) => ({ id: r.id, username: r.username, display_name: r.display_name, commands: r.commands || [] }));
  };

  /* ------------------------------------------------------------ messages -> updates */
  // Called by createMessage for every message. Returns true when a bot is in the chat.
  hooks.afterMessage = async (chat, sender, m, memberIds) => {
    const others = memberIds.filter((id) => id !== sender.id);
    if (!others.length) return false;
    const botRows = await db.all('SELECT b.user_id, u.username FROM bots b JOIN users u ON u.id=b.user_id WHERE b.user_id=ANY(?) AND u.banned=0', [others]);
    if (!botRows.length) return false;
    if (sender.is_bot || m.kind !== 'text' || !m.text) return true;       // bots do not talk to each other, and only text goes to bots
    for (const b of botRows) {
      let deliver = chat.type === 'dm';
      if (!deliver) {
        const cmd = /^\/\w+(@(\w+))?(\s|$)/.exec(m.text);
        deliver = !!cmd && (!cmd[2] || cmd[2].toLowerCase() === b.username)
          || new RegExp('@' + b.username + '\\b', 'i').test(m.text);
        if (!deliver && m.reply_to) { const rm = await db.get('SELECT sender_id FROM messages WHERE id=?', [m.reply_to]); deliver = !!rm && rm.sender_id === b.user_id; }
      }
      if (!deliver) continue;
      const cm = /^\/(\w+)/.exec(m.text);
      const msg = {
        message_id: m.id, date: Math.floor(m.created_at / 1000), text: m.text,
        from: { id: sender.id, username: sender.username, display_name: sender.display_name, is_bot: false },
        chat: { id: chat.id, type: chat.type === 'dm' ? 'private' : chat.type, title: chat.title || sender.display_name }
      };
      if (m.reply_to) msg.reply_to_message_id = m.reply_to;
      if (cm) msg.entities = [{ type: 'bot_command', offset: 0, length: cm[0].length }];
      await db.run('INSERT INTO bot_updates(bot_id,payload,created_at) VALUES(?,?::jsonb,?)', [b.user_id, JSON.stringify({ message: msg }), now()]);
      wake.emit('u' + b.user_id);
    }
    return true;
  };

  hooks.sweepers.push(async () => {
    await db.run('DELETE FROM bot_updates WHERE created_at<?', [now() - UPDATE_KEEP_MS]);
    await db.run('DELETE FROM bot_updates u USING (SELECT bot_id, MAX(id) mx FROM bot_updates GROUP BY bot_id HAVING COUNT(*) > ?) t WHERE u.bot_id=t.bot_id AND u.id <= t.mx - ?', [QUEUE_MAX, QUEUE_MAX]);
  });

  /* ------------------------------------------------------------ the Bot API */
  const api = require('express').Router();
  const ok = (res, result) => res.json({ ok: true, result });
  const err = (res, code, description) => res.status(code).json({ ok: false, error_code: code, description });
  const param = (req, k) => (req.body && req.body[k] !== undefined ? req.body[k] : req.query[k]);

  api.use('/:token', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = String(req.params.token || '');
    if (!/^\d{1,15}:[A-Za-z0-9_-]{20,64}$/.test(token)) return err(res, 401, 'Unauthorized');
    if (limited('botip:' + req.ip, 600, 60000)) return err(res, 429, 'Too Many Requests');
    const row = await db.get('SELECT b.*, u.* , b.user_id AS bot_id FROM bots b JOIN users u ON u.id=b.user_id WHERE b.token_hash=? AND u.banned=0', [P.sha256(token)]);
    if (!row) return err(res, 401, 'Unauthorized');
    if (limited('bot:' + row.bot_id, 300, 60000)) return err(res, 429, 'Too Many Requests');
    req.bot = row; next();
  });

  const chatOut = (c, bot) => ({ id: c.id, type: c.type === 'dm' ? 'private' : c.type, title: c.title || '' });
  const msgResult = async (id) => {
    const m = await db.get('SELECT * FROM messages WHERE id=?', [id]), c = await db.get('SELECT * FROM chats WHERE id=?', [m.chat_id]);
    return { message_id: m.id, date: Math.floor(m.created_at / 1000), text: m.text, chat: chatOut(c), from: { id: m.sender_id, is_bot: true } };
  };
  const botChat = async (req, res) => {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(param(req, 'chat_id')) || 0]);
    if (!c || !await memberRow(c.id, req.bot.bot_id)) { err(res, 400, 'Bad Request: chat not found'); return null; }
    return c;
  };

  api.all('/:token/getMe', (req, res) => ok(res, { id: req.bot.bot_id, is_bot: true, username: req.bot.username, display_name: req.bot.display_name, description: req.bot.description, commands: req.bot.commands || [] }));

  api.all('/:token/getUpdates', async (req, res) => {
    const id = req.bot.bot_id;
    const offset = toId(param(req, 'offset')) || 0, limit = Math.min(Math.max(Number(param(req, 'limit')) || 100, 1), 100);
    const timeout = Math.min(Math.max(Number(param(req, 'timeout')) || 0, 0), envNum('BOT_POLL_MAX_S', 25));
    if (polling.has(id)) return err(res, 409, 'Conflict: terminated by other getUpdates request');
    polling.set(id, true);
    let closed = false; res.on('close', () => { closed = true; });
    try {
      if (offset) await db.run('DELETE FROM bot_updates WHERE bot_id=? AND id<?', [id, offset]);   // confirmed: gone for good
      const fetch = () => db.all('SELECT id, payload FROM bot_updates WHERE bot_id=? AND id>=? ORDER BY id LIMIT ?', [id, offset, limit]);
      let rows = await fetch();
      const until = now() + timeout * 1000;
      while (!rows.length && timeout && now() < until && !closed) {
        await new Promise((done) => { const t = setTimeout(done, Math.min(2000, until - now())); wake.once('u' + id, () => { clearTimeout(t); done(); }); });
        rows = await fetch();
      }
      if (!closed) ok(res, rows.map((r) => Object.assign({ update_id: r.id }, r.payload)));
    } finally { polling.delete(id); }
  });

  api.all('/:token/sendMessage', async (req, res) => {
    const text = String(param(req, 'text') || '').slice(0, 4000);
    if (!text.trim()) return err(res, 400, 'Bad Request: message text is empty');
    if (limited('botsend:' + req.bot.bot_id, 60, 60000)) return err(res, 429, 'Too Many Requests: retry later');
    const c = await botChat(req, res); if (!c) return;
    const reply = toId(param(req, 'reply_to_message_id'));
    const blocked = await sendBlock(c, req.bot);
    if (blocked) return err(res, 403, 'Forbidden: ' + blocked);
    const out = await createMessage(c, req.bot, { text, reply_to: reply || undefined });
    if (out.error) return err(res, 400, 'Bad Request: ' + out.error);
    ok(res, await msgResult(out.message.id));
  });

  const ownMsg = async (req, res) => {
    const c = await botChat(req, res); if (!c) return null;
    const m = await db.get('SELECT * FROM messages WHERE id=? AND chat_id=? AND sender_id=? AND deleted=0', [toId(param(req, 'message_id')) || 0, c.id, req.bot.bot_id]);
    if (!m) { err(res, 400, 'Bad Request: message not found'); return null; }
    return m;
  };
  api.all('/:token/editMessageText', async (req, res) => {
    const text = String(param(req, 'text') || '').slice(0, 4000);
    if (!text.trim()) return err(res, 400, 'Bad Request: message text is empty');
    const m = await ownMsg(req, res); if (!m) return;
    await db.run('UPDATE messages SET text=?, edited_at=? WHERE id=?', [text, now(), m.id]);
    const nm = await db.get('SELECT * FROM messages WHERE id=?', [m.id]);
    for (const uid of await chatMemberIds(m.chat_id)) sendTo(uid, { t: 'message_edit', message: await msgOut(nm, uid) });
    ok(res, await msgResult(m.id));
  });
  api.all('/:token/deleteMessage', async (req, res) => {
    const m = await ownMsg(req, res); if (!m) return;
    await db.run("UPDATE messages SET deleted=1, text='' WHERE id=?", [m.id]);
    await db.run('UPDATE chats SET pinned_id=NULL WHERE id=? AND pinned_id=?', [m.chat_id, m.id]);
    for (const uid of await chatMemberIds(m.chat_id)) sendTo(uid, { t: 'message_delete', chat_id: m.chat_id, id: m.id });
    ok(res, true);
  });
  api.all('/:token/setMyCommands', async (req, res) => {
    let cmds;
    try { cmds = cleanCmds(param(req, 'commands')); } catch (e) { return err(res, 400, 'Bad Request: invalid commands'); }
    await db.run('UPDATE bots SET commands=?::jsonb WHERE user_id=?', [JSON.stringify(cmds), req.bot.bot_id]);
    ok(res, true);
  });
  api.use((req, res) => err(res, 404, 'Not Found: method not found'));
  api.use((e, req, res, next) => { console.error('[bot-api]', e.message); if (!res.headersSent) err(res, 500, 'Internal Server Error'); });

  app.use('/bot-api', api);
};
module.exports.MAX_BOTS_PER_USER = MAX_BOTS_PER_USER;
