'use strict';
// "Пожаловаться": a report on a message, a person or a whole chat, with a category and details.
// A report reaches the moderation: the staff of that chat (MODERATOR, ADMIN, OWNER of the chat) for messages in groups and channels,
// and the platform staff (MODERATOR, ADMIN, OWNER ranks) in the panel. Chat staff never see reports about somebody above their own level,
// and never see who reported.

const CATEGORIES = {
  spam: 'Спам', abuse: 'Оскорбления и травля', scam: 'Мошенничество', violence: 'Насилие и угрозы',
  adult: 'Контент 18+', illegal: 'Запрещённый контент', impersonation: 'Выдаёт себя за другого', other: 'Другое'
};

module.exports = function reports(ctx) {
  const { db, router, limited, getUser, sendTo, toId, now, hooks, memberRow, chatMemberIds, isContact } = ctx;
  const { Biz, route } = hooks;
  const levelOf = (u, mem) => hooks.modInfo.levelOf(u, mem);
  const L = hooks.modInfo.ROLE_LEVEL;

  async function platformStaff() { return (await db.all("SELECT id FROM users WHERE rank IN ('OWNER','ADMIN','MODERATOR') AND banned=0")).map((r) => r.id); }
  async function chatStaff(chatId) {
    const rows = await db.all("SELECT m.user_id FROM members m JOIN users u ON u.id=m.user_id WHERE m.chat_id=? AND (m.role IN ('owner','admin','moderator') OR u.rank='OWNER')", [chatId]);
    return rows.map((r) => r.user_id);
  }

  async function createReport(req, p) {
    if (limited('report:' + req.user.id, 10, 3600000)) throw new Biz('rate_limited', 429);
    const category = CATEGORIES[p.category] ? p.category : p.category == null ? 'other' : null;
    if (!category) throw new Biz('bad_category', 400);
    const details = String(p.details || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 500);
    if (category === 'other' && details.length < (p.legacy ? 1 : 5)) throw new Biz('need_details', 400);
    let messageId = null, targetUser = null, chatId = null, targetChat = null, snapshot = '';
    if (p.type === 'message') {
      const m = await db.get('SELECT * FROM messages WHERE id=?', [toId(p.id) || 0]);
      const mem = m && await memberRow(m.chat_id, req.user.id);
      if (!m || !mem || m.deleted) throw new Biz('not_found', 404);
      if (m.sender_id === req.user.id) throw new Biz('report_self', 400);
      messageId = m.id; targetUser = m.sender_id; chatId = m.chat_id;
      const chat = await db.get('SELECT secret FROM chats WHERE id=?', [m.chat_id]);
      snapshot = (m.kind === 'text' || m.kind === 'sys' ? m.text : '[' + m.kind + '] ' + (m.text || '')).slice(0, 500);
      if (chat && chat.secret) snapshot = snapshot || '[вложение]';        // the reporter chose to show this message to the moderation
    } else if (p.type === 'user') {
      const t = await getUser(toId(p.id) || 0);
      if (!t || t.banned) throw new Biz('not_found', 404);
      if (t.id === req.user.id) throw new Biz('report_self', 400);
      targetUser = t.id;
    } else if (p.type === 'chat') {
      const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(p.id) || 0]);
      if (!c || c.type === 'dm' || (!c.handle && !await memberRow(c.id, req.user.id))) throw new Biz('not_found', 404);
      targetChat = c.id; chatId = c.id;
    } else throw new Biz('bad_request', 400);
    const dup = await db.get("SELECT id FROM reports WHERE reporter_id=? AND status='open' AND COALESCE(message_id,0)=COALESCE(?,0) AND COALESCE(target_user_id,0)=COALESCE(?,0) AND COALESCE(target_chat_id,0)=COALESCE(?,0)", [req.user.id, messageId, targetUser, targetChat]);
    if (dup) throw new Biz('already_reported', 409);
    const reason = CATEGORIES[category] + (details ? ': ' + details : '');
    const row = await db.get('INSERT INTO reports(reporter_id,message_id,target_user_id,reason,category,details,chat_id,target_chat_id,snapshot,created_at) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id',
      [req.user.id, messageId, targetUser, reason, category, details, p.type === 'chat' ? null : chatId, targetChat, snapshot, now()]);
    // tell the moderation: chat staff (messages in groups/channels) and platform staff
    const tell = new Set(await platformStaff());
    if (p.type === 'message' && chatId) { const c = await db.get('SELECT type FROM chats WHERE id=?', [chatId]); if (c && c.type !== 'dm') for (const id of await chatStaff(chatId)) tell.add(id); }
    tell.delete(req.user.id);
    for (const id of tell) {
      sendTo(id, { t: 'report_new', id: row.id, chat_id: chatId, category });
      if (hooks.push) hooks.push(id, { title: 'Новая жалоба', body: CATEGORIES[category], tag: 'report', data: { type: 'report', chat_id: chatId || '' } });
    }
    return { id: row.id };
  }

  router.post('/reports', route(async (req, res) => { const b = req.body || {}; res.json(await createReport(req, { type: b.target_type, id: b.target_id, category: b.category, details: b.details })); }));
  // older clients: { reason } only
  router.post('/messages/:id/report', route(async (req, res) => res.json(await createReport(req, { type: 'message', id: req.params.id, category: (req.body || {}).category, legacy: true, details: (req.body || {}).details || (req.body || {}).reason }))));
  router.post('/users/:id/report', route(async (req, res) => res.json(await createReport(req, { type: 'user', id: req.params.id, category: (req.body || {}).category, legacy: true, details: (req.body || {}).details || (req.body || {}).reason }))));
  router.get('/report-categories', (req, res) => res.json({ categories: Object.entries(CATEGORIES).map(([id, name]) => ({ id, name })) }));

  const mini = async (id) => { const u = id && await getUser(id); return u ? { id: u.id, username: u.username, display_name: u.display_name } : null; };

  // My own reports, so the reporter sees what the moderation decided.
  router.get('/reports/mine', route(async (req, res) => {
    const rows = await db.all('SELECT * FROM reports WHERE reporter_id=? ORDER BY id DESC LIMIT 50', [req.user.id]);
    res.json({ reports: await Promise.all(rows.map(async (r) => ({ id: r.id, category: r.category, label: CATEGORIES[r.category] || r.category, details: r.details, status: r.status, resolution: r.resolution, created_at: r.created_at, resolved_at: r.resolved_at, target: await mini(r.target_user_id) }))) });
  }));

  /* ------------------------------------------------------------ chat staff */
  async function staffCtx(req) {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(req.params.id) || 0]);
    if (!c || c.type === 'dm') throw new Biz('not_found', 404);
    const mem = await memberRow(c.id, req.user.id);
    if (!mem) throw new Biz('not_member', 403);
    const lvl = levelOf(req.user, mem);
    if (lvl < L.moderator) throw new Biz('mod_forbidden', 403);
    return { c, lvl };
  }
  // a report about someone above the viewer's level is not for the viewer
  async function visibleTo(lvl, r) {
    if (!r.target_user_id) return true;
    const t = await getUser(r.target_user_id), tm = await memberRow(r.chat_id, r.target_user_id);
    return lvl > levelOf(t, tm);
  }

  router.get('/chats/:id/reports', route(async (req, res) => {
    const { c, lvl } = await staffCtx(req);
    const status = req.query.status === 'all' ? null : 'open';
    const rows = await db.all('SELECT * FROM reports WHERE chat_id=? AND message_id IS NOT NULL' + (status ? " AND status='open'" : '') + ' ORDER BY id DESC LIMIT 100', [c.id]);
    const out = [];
    for (const r of rows) {
      if (!await visibleTo(lvl, r)) continue;
      const m = await db.get('SELECT text,deleted FROM messages WHERE id=?', [r.message_id]);
      out.push({ id: r.id, category: r.category, label: CATEGORIES[r.category] || r.category, details: r.details, message_id: r.message_id, text: r.snapshot, still_there: !!m && !m.deleted, target: await mini(r.target_user_id), status: r.status, resolution: r.resolution, created_at: r.created_at });
    }
    res.json({ reports: out });
  }));
  router.post('/chats/:id/reports/:rid', route(async (req, res) => {
    const { c, lvl } = await staffCtx(req);
    const status = (req.body || {}).status;
    if (!['resolved', 'dismissed'].includes(status)) throw new Biz('bad_status', 400);
    const r = await db.get('SELECT * FROM reports WHERE id=? AND chat_id=? AND message_id IS NOT NULL', [toId(req.params.rid) || 0, c.id]);
    if (!r || !await visibleTo(lvl, r)) throw new Biz('not_found', 404);
    if (r.status !== 'open') throw new Biz('already_closed', 409);
    const note = String((req.body || {}).note || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
    await db.run('UPDATE reports SET status=?, resolved_by=?, resolved_at=?, resolution=? WHERE id=?', [status, req.user.id, now(), note, r.id]);
    await db.run('INSERT INTO mod_log(chat_id,actor_id,target_id,action,details,created_at) VALUES(?,?,?,?,?,?)', [c.id, req.user.id, r.target_user_id, 'report_' + status, (CATEGORIES[r.category] || '') + (note ? '. ' + note : ''), now()]);
    sendTo(r.reporter_id, { t: 'report_update', id: r.id, status });
    for (const id of await chatStaff(c.id)) sendTo(id, { t: 'report_update', id: r.id, status, chat_id: c.id });
    res.json({ ok: true });
  }));

  /* ------------------------------------------------------------ platform staff (panel) */
  hooks.reportOut = async (r, forPlatform) => {
    const m = r.message_id ? await db.get('SELECT text,deleted,kind FROM messages WHERE id=?', [r.message_id]) : null;
    const cid = r.target_chat_id || r.chat_id, ch = cid && await db.get('SELECT id,title,type,handle FROM chats WHERE id=?', [cid]);
    const rep = await getUser(r.reporter_id), tg = r.target_user_id ? await getUser(r.target_user_id) : null, rb = r.resolved_by && await getUser(r.resolved_by);
    return {
      id: r.id, status: r.status, reason: r.reason, category: r.category, label: CATEGORIES[r.category] || r.category, details: r.details, created_at: r.created_at,
      message_id: r.message_id, message_text: m && !m.deleted ? m.text.slice(0, 300) : null, snapshot: r.snapshot,
      chat: ch ? { id: ch.id, title: ch.title, type: ch.type } : null, reporter: rep && rep.username,
      target: tg && { id: tg.id, username: tg.username, display_name: tg.display_name }, resolved_by: rb && rb.username, resolved_at: r.resolved_at, resolution: r.resolution
    };
  };
};
module.exports.CATEGORIES = CATEGORIES;
