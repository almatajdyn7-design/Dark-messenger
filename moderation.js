'use strict';
// Moderation of groups and channels: roles, commands, bans, mutes, warnings and the moderation log.
//
//   OWNER      full control of the chat. Can not be kicked, banned, muted or demoted. Names and removes admins and moderators.
//   ADMIN      kick / ban / mute / warn members and moderators. Not the OWNER and not other admins.
//   MODERATOR  kick / ban / mute / warn ordinary members only.
//   MEMBER     no moderation rights.
//
// The platform OWNER (rank OWNER) stands above every chat: they can join any group or channel and nobody in a chat can remove them.
// Every check is made here on the server. The commands only work in chats where the sender has the right to use them.

const ROLE_LEVEL = { member: 1, moderator: 2, admin: 3, owner: 4 };
const PLATFORM_OWNER_LEVEL = 5;
const ROLE_LABEL = { owner: 'OWNER', admin: 'ADMIN', moderator: 'MODERATOR', member: 'MEMBER' };
const COMMANDS = ['kick', 'ban', 'unban', 'mute', 'unmute', 'warn', 'promote', 'demote', 'slow', 'help'];
const WARN_LIMIT = 3, AUTO_MUTE_MS = 24 * 3600000;

class ModErr extends Error { constructor(code, status) { super(code); this.code = code; this.status = status || 400; } }

module.exports = function moderation(ctx) {
  const { db, router, fail, limited, getUser, sendTo, toId, now, hooks, memberRow, createMessage, broadcastChat, userPub } = ctx;

  const levelOf = (user, mem) => (user && user.rank === 'OWNER' ? PLATFORM_OWNER_LEVEL : mem ? ROLE_LEVEL[mem.role] || 0 : 0);
  const staff = (user, mem) => levelOf(user, mem) >= ROLE_LEVEL.moderator;
  const displayName = (u) => '@' + u.username;

  /* ------------------------------------------------------------ state checks used by server.js */
  async function activeRow(table, chatId, userId) {
    const r = await db.get(`SELECT * FROM ${table} WHERE chat_id=? AND user_id=?`, [chatId, userId]);
    if (!r) return null;
    if (r.until != null && r.until <= now()) { await db.run(`DELETE FROM ${table} WHERE chat_id=? AND user_id=?`, [chatId, userId]); return null; }
    return r;
  }
  hooks.isMuted = async (chatId, userId) => !!await activeRow('chat_mutes', chatId, userId);
  hooks.isBanned = async (chatId, userId) => !!await activeRow('chat_bans', chatId, userId);
  hooks.canDeleteMessage = async (chat, mem, msg) => {
    const actor = await getUser(mem.user_id);
    const lvl = levelOf(actor, mem);
    if (lvl < ROLE_LEVEL.moderator) return false;
    const senderMem = await memberRow(chat.id, msg.sender_id);
    const senderUser = await getUser(msg.sender_id);
    return lvl > levelOf(senderUser, senderMem);      // a moderator deletes members' messages, an admin also moderators', the owner any
  };

  /* ------------------------------------------------------------ log */
  async function log(chatId, actorId, targetId, action, details) {
    await db.run('INSERT INTO mod_log(chat_id,actor_id,target_id,action,details,created_at) VALUES(?,?,?,?,?,?)', [chatId, actorId || null, targetId || null, action, String(details || '').slice(0, 300), now()]);
  }
  async function say(chat, actor, text) {
    const out = await createMessage(chat, actor, { text, sys_kind: 'mod' });
    return out.message || null;
  }

  /* ------------------------------------------------------------ parsing */
  const isModCommand = (text) => new RegExp('^/(' + COMMANDS.join('|') + ')(@\\w+)?(\\s|$)', 'i').test(String(text || '').trim());
  hooks.isModCommand = isModCommand;

  function parseDuration(tok) {
    const m = /^(\d{1,4})([mhdw])$/i.exec(tok || '');
    if (!m) return null;
    const ms = Number(m[1]) * { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[m[2].toLowerCase()];
    return ms >= 60000 && ms <= 366 * 86400000 ? ms : null;
  }
  const durText = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? m + ' мин' : m < 1440 ? Math.round(m / 60) + ' ч' : Math.round(m / 1440) + ' дн'; };

  async function findTarget(token, replyTo, chat) {
    let u = null;
    if (token && /^#\d{4,12}$/.test(token)) u = await db.get('SELECT * FROM users WHERE dark_id=?', [Number(token.slice(1))]);
    else if (token) u = await db.get('SELECT * FROM users WHERE lower(username)=?', [token.replace(/^@/, '').toLowerCase()]);
    else if (replyTo) { const m = await db.get('SELECT sender_id FROM messages WHERE id=? AND chat_id=?', [toId(replyTo), chat.id]); u = m && await getUser(m.sender_id); }
    return u || null;
  }

  /* ------------------------------------------------------------ the actions */
  // actor: user row, actorMem: member row (effective role). Returns the text for the chat.
  async function runAction(actor, chat, actorMem, action, target, opts) {
    const aLvl = levelOf(actor, actorMem);
    if (aLvl < ROLE_LEVEL.moderator) throw new ModErr('mod_forbidden', 403);
    if (target.id === actor.id) throw new ModErr('mod_self', 400);
    const tMem = await memberRow(chat.id, target.id);
    const tLvl = levelOf(target, tMem);
    const reason = String(opts.reason || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
    const why = reason ? ' Причина: ' + reason : '';
    const A = displayName(actor), T = displayName(target);
    const outrank = () => { if (aLvl <= tLvl) throw new ModErr('mod_forbidden_target', 403); };
    const needMember = () => { if (!tMem) throw new ModErr('mod_target_not_member', 404); };

    switch (action) {
      case 'kick': {
        needMember(); outrank();
        await db.run('DELETE FROM members WHERE chat_id=? AND user_id=?', [chat.id, target.id]);
        sendTo(target.id, { t: 'chat_removed', chat_id: chat.id });
        await log(chat.id, actor.id, target.id, 'kick', reason);
        return `🛡 ${A} исключил(а) ${T}.${why}`;
      }
      case 'ban': {
        outrank();
        const until = opts.duration ? now() + opts.duration : null;
        await db.run('INSERT INTO chat_bans(chat_id,user_id,by_user,reason,until,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT (chat_id,user_id) DO UPDATE SET by_user=excluded.by_user, reason=excluded.reason, until=excluded.until, created_at=excluded.created_at',
          [chat.id, target.id, actor.id, reason, until, now()]);
        if (tMem) { await db.run('DELETE FROM members WHERE chat_id=? AND user_id=?', [chat.id, target.id]); sendTo(target.id, { t: 'chat_removed', chat_id: chat.id }); }
        await log(chat.id, actor.id, target.id, 'ban', (opts.duration ? 'на ' + durText(opts.duration) + '. ' : 'навсегда. ') + reason);
        return `🛡 ${A} заблокировал(а) ${T} ${opts.duration ? 'на ' + durText(opts.duration) : 'навсегда'}.${why}`;
      }
      case 'unban': {
        if (!await db.get('SELECT 1 FROM chat_bans WHERE chat_id=? AND user_id=?', [chat.id, target.id])) throw new ModErr('mod_not_banned', 404);
        await db.run('DELETE FROM chat_bans WHERE chat_id=? AND user_id=?', [chat.id, target.id]);
        await log(chat.id, actor.id, target.id, 'unban', reason);
        return `🛡 ${A} снял(а) блокировку с ${T}.`;
      }
      case 'mute': {
        needMember(); outrank();
        const until = opts.duration ? now() + opts.duration : null;
        await db.run('INSERT INTO chat_mutes(chat_id,user_id,by_user,reason,until,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT (chat_id,user_id) DO UPDATE SET by_user=excluded.by_user, reason=excluded.reason, until=excluded.until, created_at=excluded.created_at',
          [chat.id, target.id, actor.id, reason, until, now()]);
        await log(chat.id, actor.id, target.id, 'mute', (opts.duration ? 'на ' + durText(opts.duration) + '. ' : 'до снятия. ') + reason);
        return `🛡 ${A} запретил(а) писать ${T} ${opts.duration ? 'на ' + durText(opts.duration) : 'до снятия'}.${why}`;
      }
      case 'unmute': {
        needMember();
        if (!await db.get('SELECT 1 FROM chat_mutes WHERE chat_id=? AND user_id=?', [chat.id, target.id])) throw new ModErr('mod_not_muted', 404);
        outrank();
        await db.run('DELETE FROM chat_mutes WHERE chat_id=? AND user_id=?', [chat.id, target.id]);
        await log(chat.id, actor.id, target.id, 'unmute', reason);
        return `🛡 ${A} разрешил(а) писать ${T}.`;
      }
      case 'warn': {
        needMember(); outrank();
        await db.run('INSERT INTO chat_warns(chat_id,user_id,by_user,reason,created_at) VALUES(?,?,?,?,?)', [chat.id, target.id, actor.id, reason, now()]);
        const n = (await db.get('SELECT COUNT(*) n FROM chat_warns WHERE chat_id=? AND user_id=?', [chat.id, target.id])).n;
        await log(chat.id, actor.id, target.id, 'warn', `${n}/${WARN_LIMIT}. ${reason}`);
        let text = `⚠️ ${A} предупредил(а) ${T} (${n}/${WARN_LIMIT}).${why}`;
        if (n >= WARN_LIMIT) {        // the third warning mutes for a day and starts the count again
          await db.run('DELETE FROM chat_warns WHERE chat_id=? AND user_id=?', [chat.id, target.id]);
          await db.run('INSERT INTO chat_mutes(chat_id,user_id,by_user,reason,until,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT (chat_id,user_id) DO UPDATE SET by_user=excluded.by_user, reason=excluded.reason, until=excluded.until, created_at=excluded.created_at',
            [chat.id, target.id, actor.id, 'третье предупреждение', now() + AUTO_MUTE_MS, now()]);
          await log(chat.id, actor.id, target.id, 'auto_mute', 'третье предупреждение, 24 ч');
          text += ` Лимит предупреждений: ${T} не может писать 24 часа.`;
        }
        return text;
      }
      case 'promote': {
        if (aLvl < ROLE_LEVEL.owner) throw new ModErr('mod_owner_only', 403);
        needMember();
        const role = opts.role === 'admin' ? 'admin' : 'moderator';
        if (tLvl >= ROLE_LEVEL.owner) throw new ModErr('mod_forbidden_target', 403);
        if (tMem.role === role || (role === 'moderator' && tMem.role === 'admin')) throw new ModErr('mod_already', 409);
        await db.run('UPDATE members SET role=? WHERE chat_id=? AND user_id=?', [role, chat.id, target.id]);
        await log(chat.id, actor.id, target.id, 'promote', role);
        return `⬆️ ${A} назначил(а) ${T}: ${ROLE_LABEL[role]}.`;
      }
      case 'demote': {
        if (aLvl < ROLE_LEVEL.owner) throw new ModErr('mod_owner_only', 403);
        needMember();
        if (tLvl >= ROLE_LEVEL.owner) throw new ModErr('mod_forbidden_target', 403);   // the owner can not be demoted
        if (tMem.role === 'member') throw new ModErr('mod_already', 409);
        const role = tMem.role === 'admin' ? 'moderator' : 'member';
        await db.run('UPDATE members SET role=? WHERE chat_id=? AND user_id=?', [role, chat.id, target.id]);
        await log(chat.id, actor.id, target.id, 'demote', role);
        return `⬇️ ${A} понизил(а) ${T} до ${ROLE_LABEL[role]}.`;
      }
      default: throw new ModErr('mod_bad_command', 400);
    }
  }

  // Slow mode: ordinary members and moderators may write once per N seconds. ADMIN and OWNER are exempt and may change it.
  function parseSlow(tok) {
    if (tok == null) return undefined;
    if (/^(off|0)$/i.test(tok)) return null;
    const m = /^(\d{1,5})(s|m|h)?$/i.exec(tok);
    if (!m) return undefined;
    const sec = Number(m[1]) * { s: 1, m: 60, h: 3600 }[(m[2] || 's').toLowerCase()];
    return sec >= 5 && sec <= 86400 ? sec : undefined;
  }
  async function setSlow(actor, chat, actorMem, seconds) {
    if (levelOf(actor, actorMem) < ROLE_LEVEL.admin) throw new ModErr('mod_forbidden', 403);
    if (chat.type === 'dm') throw new ModErr('mod_bad_command', 400);
    await db.run('UPDATE chats SET slow_seconds=? WHERE id=?', [seconds, chat.id]);
    const nc = await db.get('SELECT * FROM chats WHERE id=?', [chat.id]);
    await log(chat.id, actor.id, null, 'slow', seconds ? seconds + ' сек' : 'выключен');
    const text = seconds ? `🐢 ${displayName(actor)} включил(а) медленный режим: сообщение раз в ${seconds < 60 ? seconds + ' сек' : seconds < 3600 ? seconds / 60 + ' мин' : seconds / 3600 + ' ч'}.` : `🐢 ${displayName(actor)} выключил(а) медленный режим.`;
    const message = await say(nc, actor, text);
    await broadcastChat(chat.id, { t: 'chat_update', chat_id: chat.id });
    return { ok: true, action: 'slow', text, message, slow_seconds: seconds };
  }

  const helpText = (lvl) => {
    const lines = [];
    if (lvl >= ROLE_LEVEL.moderator) lines.push('/kick @имя [причина] — исключить', '/ban @имя [30m|2h|7d] [причина] — заблокировать', '/unban @имя — снять блокировку', '/mute @имя [30m|2h|7d] [причина] — запретить писать', '/unmute @имя — разрешить писать', '/warn @имя [причина] — предупреждение (3 штуки = мут на сутки)');
    if (lvl >= ROLE_LEVEL.admin) lines.push('/slow 30 — медленный режим (секунды; off — выключить)');
    if (lvl >= ROLE_LEVEL.owner) lines.push('/promote @имя [admin|moderator] — назначить роль', '/demote @имя — понизить роль');
    if (!lines.length) return 'У тебя нет модераторских прав в этом чате.';
    return lines.concat(['Имя можно заменить на #DARK_ID или ответить командой на сообщение.']).join('\n');
  };

  async function apply(actor, chat, actorMem, action, target, opts) {
    if (limited('mod:' + actor.id, 40, 60000)) throw new ModErr('rate_limited', 429);
    const text = await runAction(actor, chat, actorMem, action, target, opts || {});
    const message = await say(chat, actor, text);
    await broadcastChat(chat.id, { t: 'chat_update', chat_id: chat.id });
    return { ok: true, action, text, message };
  }

  // A command typed into the message box. Returns { status, body } for server.js to send.
  hooks.modCommand = async (actor, chat, actorMem, body) => {
    try {
      const m = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(String(body.text || '').trim());
      const action = m[1].toLowerCase();
      if (action === 'help') return { body: { ok: true, system: helpText(levelOf(actor, actorMem)) } };
      if (levelOf(actor, actorMem) < ROLE_LEVEL.moderator) throw new ModErr('mod_forbidden', 403);
      const toks = (m[2] || '').split(/\s+/).filter(Boolean);
      if (action === 'slow') {
        const sec = parseSlow(toks[0]);
        if (sec === undefined) throw new ModErr('mod_bad_duration', 400);
        return { body: await setSlow(actor, chat, actorMem, sec) };
      }
      let targetTok = null;
      if (toks.length && /^[@#]/.test(toks[0])) targetTok = toks.shift();
      else if (toks.length && !body.reply_to && /^[a-z0-9_]{3,24}$/i.test(toks[0]) && !parseDuration(toks[0]) && !['admin', 'moderator'].includes(toks[0].toLowerCase())) targetTok = toks.shift();
      const target = await findTarget(targetTok, body.reply_to, chat);
      if (!target) throw new ModErr(targetTok || body.reply_to ? 'mod_target_not_found' : 'mod_need_target', targetTok || body.reply_to ? 404 : 400);
      const opts = {};
      if (['ban', 'mute'].includes(action) && toks.length) { const d = parseDuration(toks[0]); if (d) { opts.duration = d; toks.shift(); } else if (/^\d/.test(toks[0])) throw new ModErr('mod_bad_duration', 400); }
      if (action === 'promote' && toks.length && ['admin', 'moderator'].includes(toks[0].toLowerCase())) opts.role = toks.shift().toLowerCase();
      opts.reason = toks.join(' ');
      return { body: await apply(actor, chat, actorMem, action, target, opts) };
    } catch (e) {
      if (e instanceof ModErr) return { status: e.status, body: { error: e.code } };
      throw e;
    }
  };

  /* ------------------------------------------------------------ REST used by the member menu */
  router.post('/chats/:id/mod', async (req, res) => {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(req.params.id) || 0]);
    if (!c || c.type === 'dm') return fail(res, 404, 'not_found');
    const mem = await memberRow(c.id, req.user.id);
    if (!mem) return fail(res, 403, 'not_member');
    const b = req.body || {};
    try {
      const action = String(b.action || '');
      if (!COMMANDS.includes(action) || action === 'help' || action === 'slow') throw new ModErr('mod_bad_command', 400);
      const target = await getUser(b.user_id);
      if (!target) throw new ModErr('mod_target_not_found', 404);
      let duration = null;
      if (b.duration) { duration = parseDuration(String(b.duration)); if (!duration) throw new ModErr('mod_bad_duration', 400); }
      res.json(await apply(req.user, c, mem, action, target, { duration, reason: b.reason, role: b.role }));
    } catch (e) {
      if (e instanceof ModErr) return fail(res, e.status, e.code);
      throw e;
    }
  });

  router.patch('/chats/:id/slow', async (req, res) => {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(req.params.id) || 0]);
    if (!c || c.type === 'dm') return fail(res, 404, 'not_found');
    const mem = await memberRow(c.id, req.user.id);
    if (!mem) return fail(res, 403, 'not_member');
    try {
      const raw = (req.body || {}).seconds;
      const sec = raw == null || raw === 0 ? null : parseSlow(String(raw));
      if (sec === undefined) throw new ModErr('mod_bad_duration', 400);
      res.json(await setSlow(req.user, c, mem, sec));
    } catch (e) { if (e instanceof ModErr) return fail(res, e.status, e.code); throw e; }
  });

  router.get('/chats/:id/modlog', async (req, res) => {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(req.params.id) || 0]);
    if (!c || c.type === 'dm') return fail(res, 404, 'not_found');
    const mem = await memberRow(c.id, req.user.id);
    if (!mem) return fail(res, 403, 'not_member');
    if (!staff(req.user, mem)) return fail(res, 403, 'mod_forbidden');
    const before = toId(req.query.before) || 9e15;
    const rows = await db.all('SELECT * FROM mod_log WHERE chat_id=? AND id<? ORDER BY id DESC LIMIT 60', [c.id, before]);
    const mini = async (id) => { const u = id && await getUser(id); return u ? { id: u.id, username: u.username, display_name: u.display_name } : null; };
    res.json({
      log: await Promise.all(rows.map(async (r) => ({ id: r.id, action: r.action, details: r.details, created_at: r.created_at, actor: await mini(r.actor_id), target: await mini(r.target_id) }))),
      has_more: rows.length === 60
    });
  });

  // Who is banned or muted right now (so the menu can offer "unban" / "unmute").
  router.get('/chats/:id/restrictions', async (req, res) => {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(req.params.id) || 0]);
    if (!c || c.type === 'dm') return fail(res, 404, 'not_found');
    const mem = await memberRow(c.id, req.user.id);
    if (!mem) return fail(res, 403, 'not_member');
    if (!staff(req.user, mem)) return fail(res, 403, 'mod_forbidden');
    const fill = async (rows) => Promise.all(rows.filter((r) => r.until == null || r.until > now()).map(async (r) => { const u = await getUser(r.user_id); return { user: u ? { id: u.id, username: u.username, display_name: u.display_name } : null, reason: r.reason, until: r.until, created_at: r.created_at }; }));
    res.json({
      bans: await fill(await db.all('SELECT * FROM chat_bans WHERE chat_id=? ORDER BY created_at DESC LIMIT 100', [c.id])),
      mutes: await fill(await db.all('SELECT * FROM chat_mutes WHERE chat_id=? ORDER BY created_at DESC LIMIT 100', [c.id]))
    });
  });

  // The platform OWNER entered a chat they were not in: everybody in the chat sees it, and the log keeps it.
  hooks.ownerJoined = async (chat, owner) => {
    await log(chat.id, owner.id, owner.id, 'owner_join', 'OWNER платформы вошёл в чат');
    await say(chat, owner, '🛡 OWNER платформы вошёл в чат.');
  };

  hooks.modInfo = { ROLE_LEVEL, levelOf, COMMANDS };
};
module.exports.ROLE_LEVEL = ROLE_LEVEL;
