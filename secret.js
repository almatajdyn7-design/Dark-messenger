'use strict';
// Secret chats: a one-to-one chat with extra protection.
//   - messages can disappear after a timer (counted from the moment they are sent);
//   - the chat is not searchable, messages can not be forwarded out of it, push notifications carry no sender and no text;
//   - the Android app blocks screenshots and screen recording while a secret chat is open (the app calls SecureScreen).
// What it is NOT: end-to-end encryption. The server still stores the messages until they expire, so the server owner can technically read them.

const TTL_CHOICES = [null, 30, 300, 3600, 86400, 604800];
const AUTO_CHOICES = [null, 3600, 86400, 604800, 2592000];   // auto-delete in ordinary chats: 1 hour, 1 day, 7 days, 30 days

module.exports = function secret(ctx) {
  const { db, router, fail, limited, getUser, sendTo, isBlocked, toId, now, hooks, chatSummary, createMessage, chatMemberIds, memberRow } = ctx;
  const { Biz, route } = hooks;

  router.post('/chats/secret', route(async (req, res) => {
    const t = await getUser((req.body || {}).user_id);
    if (!t || t.banned || t.is_bot) throw new Biz('not_found', 404);
    if (t.id === req.user.id) throw new Biz('self_dm', 400);
    if (limited('secret:' + req.user.id, 20, 600000)) throw new Biz('rate_limited', 429);
    if (await isBlocked(t.id, req.user.id) || await isBlocked(req.user.id, t.id)) throw new Biz('blocked', 403);
    if (t.priv_who_can_message === 'contacts' && !await ctx.isContact(t.id, req.user.id)) throw new Biz('contacts_only', 403);
    const key = 'secret:' + Math.min(t.id, req.user.id) + ':' + Math.max(t.id, req.user.id);
    let c = await db.get('SELECT * FROM chats WHERE dm_key=?', [key]);
    if (!c) {
      c = await db.get("INSERT INTO chats(type,dm_key,secret,created_at) VALUES('dm',?,TRUE,?) ON CONFLICT (dm_key) DO NOTHING RETURNING *", [key, now()]);
      if (c) {
        await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'member', ?)", [c.id, req.user.id, now()]);
        await db.run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?, 'member', ?)", [c.id, t.id, now()]);
        sendTo(t.id, { t: 'chat_update', chat_id: c.id });
      } else c = await db.get('SELECT * FROM chats WHERE dm_key=?', [key]);
    }
    res.json({ chat: await chatSummary(c, req.user.id) });
  }));

  // Either person in a secret chat can change the timer. null = messages stay.
  router.patch('/chats/:id/ttl', route(async (req, res) => {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(req.params.id) || 0]);
    if (!c) throw new Biz('not_found', 404);
    const mem = await memberRow(c.id, req.user.id);
    if (!mem) throw new Biz('not_member', 403);
    if (!c.secret && c.type !== 'dm' && mem.role !== 'owner' && mem.role !== 'admin') throw new Biz('chat_admin_only', 403);   // auto-delete in groups and channels: owner and admins
    const raw = (req.body || {}).ttl_seconds;
    const ttl = raw == null || raw === 0 ? null : Number(raw);
    if (!(c.secret ? TTL_CHOICES : AUTO_CHOICES).includes(ttl)) throw new Biz('bad_ttl', 400);
    if (ttl === c.ttl_seconds) return res.json({ chat: await chatSummary(c, req.user.id) });
    await db.run('UPDATE chats SET ttl_seconds=? WHERE id=?', [ttl, c.id]);
    const nc = await db.get('SELECT * FROM chats WHERE id=?', [c.id]);
    const label = ttl == null ? 'выключены' : ttl < 60 ? ttl + ' сек' : ttl < 3600 ? ttl / 60 + ' мин' : ttl < 86400 ? ttl / 3600 + ' ч' : ttl / 86400 + ' дн';
    await createMessage(nc, req.user, { text: (c.secret ? '⏱ Исчезающие сообщения: ' : '🗑 Автоудаление сообщений: ') + label + '.', sys_kind: 'mod' });
    for (const uid of await chatMemberIds(c.id)) sendTo(uid, { t: 'chat_update', chat_id: c.id });
    res.json({ chat: await chatSummary(nc, req.user.id) });
  }));

  // Removes expired messages for good: the text and the attached file are wiped, and the chat is told.
  async function sweep() {
    const rows = await db.all(
      `WITH old AS (SELECT id, file_id FROM messages WHERE expires_at IS NOT NULL AND expires_at<=? AND deleted=0 FOR UPDATE)
       UPDATE messages m SET deleted=1, text='', file_id=NULL, expires_at=NULL FROM old WHERE m.id=old.id RETURNING m.id, m.chat_id, old.file_id AS file_id`, [now()]);
    if (!rows.length) return 0;
    await db.run('UPDATE chats SET pinned_id=NULL WHERE pinned_id=ANY(?)', [rows.map((r) => r.id)]);
    const files = rows.map((r) => r.file_id).filter(Boolean);
    // the file rows go too, unless another message still uses them
    if (files.length) await db.run('DELETE FROM files f WHERE f.id=ANY(?) AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.file_id=f.id)', [files]);
    const byChat = new Map();
    for (const r of rows) { if (!byChat.has(r.chat_id)) byChat.set(r.chat_id, []); byChat.get(r.chat_id).push(r.id); }
    for (const [chatId, ids] of byChat) {
      const members = await chatMemberIds(chatId);
      for (const id of ids) for (const uid of members) sendTo(uid, { t: 'message_delete', chat_id: chatId, id });
    }
    return rows.length;
  }
  hooks.sweepers.push(sweep);
  hooks.sweepExpired = sweep;
};
module.exports.TTL_CHOICES = TTL_CHOICES;
