'use strict';
// 0.5.0 stage 1: chat folders, per-chat notification / favourite / wallpaper preferences, saved items ("Избранное"),
// scheduled messages, polls, search by media kind, support tickets.
// Everything is checked on the server: the app only shows what the server allows.

const crypto = require('crypto');

const WALLPAPERS = ['grid', 'carbon', 'matrix', 'aurora', 'scan', 'plain', 'ember', 'ocean'];
const FOREVER = 9007199254740991;
const MUTE_CHOICES = { off: 0, '1h': 3600e3, '8h': 8 * 3600e3, '1d': 86400e3, '7d': 7 * 86400e3, forever: FOREVER };
const TICKET_CATEGORIES = { bug: 'Ошибка в приложении', account: 'Мой аккаунт', abuse: 'Нарушение правил', gifts: 'Монеты и подарки', idea: 'Идея', other: 'Другое' };
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const oneLine = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const hasUrl = (t) => /https?:\/\/\S+/i.test(t || '');

module.exports = function extras(ctx) {
  const { db, router, limited, getUser, sendTo, toId, now, hooks, memberRow, chatMemberIds, createMessage, sendBlock, broadcastChat, chatSummary, msgOut, isChatAdmin, need } = ctx;
  const { Biz, route } = hooks;

  async function chatFor(req, id) {
    const c = await db.get('SELECT * FROM chats WHERE id=?', [toId(id) || 0]);
    if (!c) throw new Biz('not_found', 404);
    const mem = await memberRow(c.id, req.user.id);
    if (!mem) throw new Biz('not_member', 403);
    return { c, mem };
  }

  /* ================================================================ preferences per chat */
  const prefsOut = (r) => ({ chat_id: Number(r.chat_id), muted_until: Number(r.muted_until), mentions_only: !!r.mentions_only, favorite: !!r.favorite, wallpaper: r.wallpaper });

  router.get('/chat-prefs', route(async (req, res) => {
    const rows = await db.all('SELECT p.* FROM chat_prefs p JOIN members m ON m.chat_id=p.chat_id AND m.user_id=p.user_id WHERE p.user_id=?', [req.user.id]);
    res.json({ prefs: rows.map(prefsOut), wallpapers: WALLPAPERS });
  }));

  router.put('/chats/:id/prefs', route(async (req, res) => {
    const { c } = await chatFor(req, req.params.id);
    const b = req.body || {};
    const cur = (await db.get('SELECT * FROM chat_prefs WHERE user_id=? AND chat_id=?', [req.user.id, c.id])) || { muted_until: 0, mentions_only: false, favorite: false, wallpaper: '' };
    let muted = Number(cur.muted_until), mo = !!cur.mentions_only, fav = !!cur.favorite, wp = cur.wallpaper;
    if (b.mute !== undefined) {
      if (!(b.mute in MUTE_CHOICES)) throw new Biz('bad_mute', 400);
      muted = MUTE_CHOICES[b.mute] === 0 ? 0 : MUTE_CHOICES[b.mute] === FOREVER ? FOREVER : now() + MUTE_CHOICES[b.mute];
    }
    if (b.mentions_only !== undefined) mo = !!b.mentions_only;
    if (b.favorite !== undefined) fav = !!b.favorite;
    if (b.wallpaper !== undefined) {
      const w = String(b.wallpaper || '');
      if (w === '') wp = '';
      else if (w.startsWith('preset:')) { if (!WALLPAPERS.includes(w.slice(7))) throw new Biz('bad_wallpaper', 400); wp = w; }
      else if (w.startsWith('file:')) {
        const f = await db.get('SELECT id,mime,size FROM files WHERE id=? AND owner_id=?', [w.slice(5), req.user.id]);
        if (!f || !/^image\/(png|jpeg|webp)$/.test(f.mime)) throw new Biz('bad_wallpaper', 400);
        if (f.size > 3 * 1024 * 1024) throw new Biz('wallpaper_too_big', 400);
        wp = w;
      } else throw new Biz('bad_wallpaper', 400);
    }
    await db.run(`INSERT INTO chat_prefs(user_id,chat_id,muted_until,mentions_only,favorite,wallpaper) VALUES(?,?,?,?,?,?)
      ON CONFLICT (user_id,chat_id) DO UPDATE SET muted_until=EXCLUDED.muted_until, mentions_only=EXCLUDED.mentions_only, favorite=EXCLUDED.favorite, wallpaper=EXCLUDED.wallpaper`,
      [req.user.id, c.id, muted, mo, fav, wp]);
    const out = prefsOut({ chat_id: c.id, muted_until: muted, mentions_only: mo, favorite: fav, wallpaper: wp });
    sendTo(req.user.id, { t: 'prefs', prefs: out });      // the user's other devices
    res.json({ prefs: out });
  }));

  // Should a push for this message be held back for this person? Muted chat, or "mentions only" without a mention or a reply to them.
  hooks.pushMuted = async (uid, chat, m, replyOwnerId) => {
    const p = await db.get('SELECT muted_until, mentions_only FROM chat_prefs WHERE user_id=? AND chat_id=?', [uid, chat.id]);
    if (!p) return false;
    const mentioned = async () => {
      if (replyOwnerId && replyOwnerId === uid) return true;
      const u = await getUser(uid);
      return !!u && new RegExp('(^|[^a-z0-9_])@' + u.username.replace(/[^a-z0-9_]/gi, '') + '($|[^a-z0-9_])', 'i').test(m.text || '');
    };
    const mentionedNow = p.mentions_only || Number(p.muted_until) > now() ? await mentioned() : false;
    if (mentionedNow) return false;          // a personal mention always gets through, even in a muted chat
    if (Number(p.muted_until) > now()) return true;
    return !!p.mentions_only;
  };

  /* ===================================================================== folders */
  const MAX_FOLDERS = 10, MAX_FOLDER_CHATS = 200;
  async function folderOut(f) {
    const ids = await db.all('SELECT fc.chat_id FROM folder_chats fc JOIN members m ON m.chat_id=fc.chat_id AND m.user_id=? WHERE fc.folder_id=? ORDER BY fc.chat_id', [f.user_id, f.id]);
    return { id: Number(f.id), name: f.name, icon: f.icon, position: f.position, chat_ids: ids.map((r) => Number(r.chat_id)) };
  }
  async function memberChats(userId, ids) {
    const want = [...new Set((Array.isArray(ids) ? ids : []).map(toId).filter(Boolean))];
    if (!want.length) return [];
    return (await db.all('SELECT chat_id FROM members WHERE user_id=? AND chat_id=ANY(?)', [userId, want])).map((r) => Number(r.chat_id));
  }
  const folderName = (b, required) => {
    const n = oneLine(b.name, 24);
    if (required && n.length < 1) throw new Biz('bad_name', 400);
    return n;
  };
  const folderIcon = (b, dflt) => { const i = b.icon === undefined ? dflt : String(b.icon || '').trim().slice(0, 8); return i || '📁'; };
  async function ownFolder(req) {
    const f = await db.get('SELECT * FROM chat_folders WHERE id=? AND user_id=?', [toId(req.params.id) || 0, req.user.id]);
    if (!f) throw new Biz('not_found', 404);
    return f;
  }

  router.get('/folders', route(async (req, res) => {
    const rows = await db.all('SELECT * FROM chat_folders WHERE user_id=? ORDER BY position, id', [req.user.id]);
    res.json({ folders: await Promise.all(rows.map(folderOut)), max: MAX_FOLDERS });
  }));
  router.post('/folders', route(async (req, res) => {
    const b = req.body || {};
    const name = folderName(b, true);
    const n = (await db.get('SELECT COUNT(*) n FROM chat_folders WHERE user_id=?', [req.user.id])).n;
    if (n >= MAX_FOLDERS) throw new Biz('too_many_folders', 400);
    if (await db.get('SELECT 1 FROM chat_folders WHERE user_id=? AND lower(name)=lower(?)', [req.user.id, name])) throw new Biz('folder_exists', 409);
    const f = await db.get('INSERT INTO chat_folders(user_id,name,icon,position,created_at) VALUES(?,?,?,?,?) RETURNING *', [req.user.id, name, folderIcon(b), n, now()]);
    for (const cid of (await memberChats(req.user.id, b.chat_ids)).slice(0, MAX_FOLDER_CHATS)) await db.run('INSERT INTO folder_chats(folder_id,chat_id) VALUES(?,?) ON CONFLICT DO NOTHING', [f.id, cid]);
    sendTo(req.user.id, { t: 'folders_changed' });
    res.json({ folder: await folderOut(f) });
  }));
  router.patch('/folders/:id', route(async (req, res) => {
    const f = await ownFolder(req), b = req.body || {};
    if (b.name !== undefined) {
      const name = folderName(b, true);
      if (await db.get('SELECT 1 FROM chat_folders WHERE user_id=? AND lower(name)=lower(?) AND id<>?', [req.user.id, name, f.id])) throw new Biz('folder_exists', 409);
      await db.run('UPDATE chat_folders SET name=? WHERE id=?', [name, f.id]);
    }
    if (b.icon !== undefined) await db.run('UPDATE chat_folders SET icon=? WHERE id=?', [folderIcon(b), f.id]);
    if (Array.isArray(b.chat_ids)) {            // replace the whole list
      const keep = (await memberChats(req.user.id, b.chat_ids)).slice(0, MAX_FOLDER_CHATS);
      await db.run('DELETE FROM folder_chats WHERE folder_id=?', [f.id]);
      for (const cid of keep) await db.run('INSERT INTO folder_chats(folder_id,chat_id) VALUES(?,?) ON CONFLICT DO NOTHING', [f.id, cid]);
    }
    if (Array.isArray(b.add)) {
      const have = (await db.get('SELECT COUNT(*) n FROM folder_chats WHERE folder_id=?', [f.id])).n;
      const add = await memberChats(req.user.id, b.add);
      if (Number(have) + add.length > MAX_FOLDER_CHATS) throw new Biz('folder_full', 400);
      for (const cid of add) await db.run('INSERT INTO folder_chats(folder_id,chat_id) VALUES(?,?) ON CONFLICT DO NOTHING', [f.id, cid]);
    }
    if (Array.isArray(b.remove)) { const rm = [...new Set(b.remove.map(toId).filter(Boolean))]; if (rm.length) await db.run('DELETE FROM folder_chats WHERE folder_id=? AND chat_id=ANY(?)', [f.id, rm]); }
    sendTo(req.user.id, { t: 'folders_changed' });
    res.json({ folder: await folderOut(await db.get('SELECT * FROM chat_folders WHERE id=?', [f.id])) });
  }));
  router.delete('/folders/:id', route(async (req, res) => {
    const f = await ownFolder(req);
    await db.run('DELETE FROM chat_folders WHERE id=?', [f.id]);
    sendTo(req.user.id, { t: 'folders_changed' });
    res.json({ ok: true });
  }));

  /* ================================================================= saved items */
  const MAX_SAVED = 500, MAX_SAVED_FILES = 50;
  async function savedOut(r) {
    let file = null;
    if (r.file_id) file = await db.get('SELECT id,name,mime,size FROM files WHERE id=?', [r.file_id]);
    return { id: Number(r.id), kind: r.kind, text: r.text, file, from_name: r.from_name, chat_title: r.chat_title, created_at: Number(r.created_at) };
  }
  const SAVED_KINDS = ['text', 'image', 'video', 'voice', 'audio', 'file', 'link', 'note'];

  router.post('/saved', route(async (req, res) => {
    if (limited('saved:' + req.user.id, 60, 600000)) throw new Biz('rate_limited', 429);
    const m = await db.get('SELECT * FROM messages WHERE id=?', [toId((req.body || {}).message_id) || 0]);
    if (!m || m.deleted) throw new Biz('not_found', 404);
    const mem = await memberRow(m.chat_id, req.user.id);
    if (!mem) throw new Biz('not_found', 404);
    const chat = await db.get('SELECT * FROM chats WHERE id=?', [m.chat_id]);
    if (chat.secret) throw new Biz('secret_no_save', 403);
    if (['gift', 'call', 'sys', 'poll'].includes(m.kind)) throw new Biz('not_savable', 400);
    const dup = await db.get('SELECT id FROM saved_items WHERE user_id=? AND src_message_id=?', [req.user.id, m.id]);
    if (dup) return res.json({ id: Number(dup.id), already: true });
    const n = await db.get('SELECT COUNT(*) n, COUNT(file_id) f FROM saved_items WHERE user_id=?', [req.user.id]);
    if (Number(n.n) >= MAX_SAVED) throw new Biz('saved_full', 400);
    let fid = null;
    if (m.file_id) {
      if (Number(n.f) >= MAX_SAVED_FILES) throw new Biz('saved_files_full', 400);
      fid = crypto.randomBytes(16).toString('hex');
      const r = await db.run('INSERT INTO files(id,owner_id,name,mime,size,created_at,data) SELECT ?,?,name,mime,size,?,data FROM files WHERE id=?', [fid, req.user.id, now(), m.file_id]);
      if (!r.changes) throw new Biz('not_found', 404);
    }
    const sender = await getUser(m.sender_id);
    const kind = m.kind === 'text' && hasUrl(m.text) ? 'link' : m.kind;
    const row = await db.get('INSERT INTO saved_items(user_id,kind,text,file_id,from_name,chat_title,src_message_id,created_at) VALUES(?,?,?,?,?,?,?,?) RETURNING id',
      [req.user.id, kind, m.text, fid, sender ? sender.display_name : '', chat.type === 'dm' ? '' : (chat.title || ''), m.id, now()]);
    res.json({ id: Number(row.id) });
  }));
  router.post('/saved/note', route(async (req, res) => {
    if (limited('saved:' + req.user.id, 60, 600000)) throw new Biz('rate_limited', 429);
    const text = clean((req.body || {}).text, 4000);
    if (!text) throw new Biz('empty', 400);
    if (Number((await db.get('SELECT COUNT(*) n FROM saved_items WHERE user_id=?', [req.user.id])).n) >= MAX_SAVED) throw new Biz('saved_full', 400);
    const row = await db.get('INSERT INTO saved_items(user_id,kind,text,created_at) VALUES(?,?,?,?) RETURNING *', [req.user.id, hasUrl(text) ? 'link' : 'note', text, now()]);
    res.json({ item: await savedOut(row) });
  }));
  router.get('/saved', route(async (req, res) => {
    const kind = String(req.query.kind || 'all'), q = String(req.query.q || '').trim().slice(0, 60), before = toId(req.query.before);
    const where = ['s.user_id=?'], args = [req.user.id];
    if (kind === 'media') where.push("s.kind IN ('image','video')");
    else if (kind === 'files') where.push("s.kind IN ('file','audio')");
    else if (SAVED_KINDS.includes(kind)) { where.push('s.kind=?'); args.push(kind); }
    if (q) { where.push("(s.text ILIKE ? ESCAPE '\\' OR s.from_name ILIKE ? ESCAPE '\\')"); const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%'; args.push(like, like); }
    if (before) { where.push('s.id<?'); args.push(before); }
    const rows = await db.all('SELECT s.* FROM saved_items s WHERE ' + where.join(' AND ') + ' ORDER BY s.id DESC LIMIT 50', args);
    res.json({ items: await Promise.all(rows.map(savedOut)), has_more: rows.length === 50 });
  }));
  router.delete('/saved/:id', route(async (req, res) => {
    const r = await db.get('DELETE FROM saved_items WHERE id=? AND user_id=? RETURNING file_id', [toId(req.params.id) || 0, req.user.id]);
    if (!r) throw new Biz('not_found', 404);
    if (r.file_id) await db.run('DELETE FROM files f WHERE f.id=? AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.file_id=f.id) AND NOT EXISTS (SELECT 1 FROM saved_items s WHERE s.file_id=f.id)', [r.file_id]);
    res.json({ ok: true });
  }));

  /* ============================================================ scheduled messages */
  const MAX_PENDING = 30, MAX_PENDING_CHAT = 10, MIN_AHEAD = 15e3, MAX_AHEAD = 90 * 86400e3;
  const schedOut = (r) => ({ id: Number(r.id), chat_id: Number(r.chat_id), text: r.text, kind: r.kind, file_id: r.file_id, send_at: Number(r.send_at), status: r.status, error: r.error });

  router.post('/chats/:id/schedule', route(async (req, res) => {
    const { c } = await chatFor(req, req.params.id);
    if (limited('sched:' + req.user.id, 30, 600000)) throw new Biz('rate_limited', 429);
    const b = req.body || {};
    const text = clean(b.text, 4000), sendAt = Number(b.send_at);
    if (!Number.isFinite(sendAt) || sendAt < now() + MIN_AHEAD) throw new Biz('bad_time', 400);
    if (sendAt > now() + MAX_AHEAD) throw new Biz('too_far', 400);
    let fid = null;
    if (b.file_id) {
      const f = await db.get('SELECT id FROM files WHERE id=? AND owner_id=?', [String(b.file_id), req.user.id]);
      if (!f) throw new Biz('bad_file', 400);
      fid = f.id;
    }
    if (!text && !fid) throw new Biz('empty', 400);
    if (b.reply_to) { const r = await db.get('SELECT chat_id FROM messages WHERE id=?', [toId(b.reply_to) || 0]); if (!r || r.chat_id !== c.id) throw new Biz('bad_reply', 400); }
    const blocked = await sendBlock(c, req.user);          // fail early if the chat does not accept messages from this person now
    if (blocked) throw new Biz(blocked, 403);
    const cnt = await db.get("SELECT COUNT(*) n, COUNT(*) FILTER (WHERE chat_id=?) c FROM scheduled_messages WHERE user_id=? AND status='pending'", [c.id, req.user.id]);
    if (Number(cnt.n) >= MAX_PENDING || Number(cnt.c) >= MAX_PENDING_CHAT) throw new Biz('too_many_scheduled', 400);
    const row = await db.get('INSERT INTO scheduled_messages(user_id,chat_id,text,file_id,kind,reply_to,send_at,created_at) VALUES(?,?,?,?,?,?,?,?) RETURNING *',
      [req.user.id, c.id, text, fid, b.kind === 'voice' ? 'voice' : null, b.reply_to ? toId(b.reply_to) : null, sendAt, now()]);
    res.json({ scheduled: schedOut(row) });
  }));
  router.get('/scheduled', route(async (req, res) => {
    const cid = toId(req.query.chat_id);
    const rows = await db.all("SELECT * FROM scheduled_messages WHERE user_id=? AND (status='pending' OR (status='failed' AND send_at>?))" + (cid ? ' AND chat_id=?' : '') + ' ORDER BY send_at LIMIT 100',
      cid ? [req.user.id, now() - 7 * 86400e3, cid] : [req.user.id, now() - 7 * 86400e3]);
    res.json({ scheduled: rows.map(schedOut) });
  }));
  router.patch('/scheduled/:id', route(async (req, res) => {
    const b = req.body || {};
    const r = await db.get("SELECT * FROM scheduled_messages WHERE id=? AND user_id=? AND status='pending'", [toId(req.params.id) || 0, req.user.id]);
    if (!r) throw new Biz('not_found', 404);
    const text = b.text === undefined ? r.text : clean(b.text, 4000);
    const at = b.send_at === undefined ? Number(r.send_at) : Number(b.send_at);
    if (!Number.isFinite(at) || at < now() + MIN_AHEAD) throw new Biz('bad_time', 400);
    if (at > now() + MAX_AHEAD) throw new Biz('too_far', 400);
    if (!text && !r.file_id) throw new Biz('empty', 400);
    const u = await db.get("UPDATE scheduled_messages SET text=?, send_at=? WHERE id=? AND status='pending' RETURNING *", [text, at, r.id]);
    if (!u) throw new Biz('not_found', 404);
    res.json({ scheduled: schedOut(u) });
  }));
  router.delete('/scheduled/:id', route(async (req, res) => {
    const r = await db.get("UPDATE scheduled_messages SET status='cancelled' WHERE id=? AND user_id=? AND status IN ('pending','failed') RETURNING id", [toId(req.params.id) || 0, req.user.id]);
    if (!r) throw new Biz('not_found', 404);
    res.json({ ok: true });
  }));

  let schedBooted = false;
  async function sendDue() {
    if (!schedBooted) { schedBooted = true; await db.run("UPDATE scheduled_messages SET status='failed', error='interrupted' WHERE status='sending'"); }
    const rows = await db.all("UPDATE scheduled_messages SET status='sending' WHERE id IN (SELECT id FROM scheduled_messages WHERE status='pending' AND send_at<=? ORDER BY send_at LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *", [now()]);
    for (const r of rows) {
      let err = '';
      try {
        const user = await getUser(r.user_id), c = await db.get('SELECT * FROM chats WHERE id=?', [r.chat_id]);
        if (!user || user.banned || !c) err = 'not_found';
        else {
          err = (await sendBlock(c, user)) || '';
          if (!err) {
            let reply = r.reply_to;
            if (reply) { const x = await db.get('SELECT chat_id,deleted FROM messages WHERE id=?', [reply]); if (!x || x.deleted || x.chat_id !== c.id) reply = null; }
            const out = await createMessage(c, user, { text: r.text, kind: r.kind, file_id: r.file_id, reply_to: reply });
            if (out.error) err = out.error;
          }
        }
      } catch (e) { err = 'server_error'; console.error('[schedule]', e.message); }
      await db.run('UPDATE scheduled_messages SET status=?, error=? WHERE id=?', [err ? 'failed' : 'sent', err, r.id]);
      sendTo(r.user_id, { t: 'scheduled_update', id: Number(r.id), chat_id: Number(r.chat_id), status: err ? 'failed' : 'sent', error: err });
    }
    return rows.length;
  }
  hooks.sweepers.push(sendDue);

  /* ======================================================================= polls */
  const POLL_KEEP_VOTERS = 5;
  async function pollRow(id) { return db.get('SELECT * FROM polls WHERE id=?', [id]); }
  async function pollView(p, viewerId) {
    const opts = await db.all('SELECT * FROM poll_options WHERE poll_id=? ORDER BY pos', [p.id]);
    const votes = await db.all('SELECT option_id, user_id FROM poll_votes WHERE poll_id=? ORDER BY created_at', [p.id]);
    const by = new Map(opts.map((o) => [Number(o.id), []]));
    for (const v of votes) by.get(Number(v.option_id)).push(Number(v.user_id));
    const voters = new Set(votes.map((v) => Number(v.user_id)));
    const out = [];
    for (const o of opts) {
      const ids = by.get(Number(o.id));
      const item = { id: Number(o.id), text: o.text, votes: ids.length };
      if (!p.anonymous) item.voters = (await Promise.all(ids.slice(0, POLL_KEEP_VOTERS).map(async (uid) => { const u = await getUser(uid); return u ? { id: u.id, display_name: u.display_name } : null; }))).filter(Boolean);
      out.push(item);
    }
    return {
      id: Number(p.id), message_id: Number(p.message_id), chat_id: Number(p.chat_id), question: p.question, multiple: !!p.multiple, anonymous: !!p.anonymous,
      closed: !!p.closed || (!!p.closes_at && Number(p.closes_at) <= now()), closes_at: p.closes_at ? Number(p.closes_at) : null,
      total_voters: voters.size, options: out, mine: viewerId ? votes.filter((v) => Number(v.user_id) === viewerId).map((v) => Number(v.option_id)) : []
    };
  }
  hooks.pollOut = async (messageId, viewerId) => { const p = await db.get('SELECT * FROM polls WHERE message_id=?', [messageId]); return p ? pollView(p, viewerId) : null; };
  async function pushPoll(p) {
    for (const uid of await chatMemberIds(p.chat_id)) sendTo(uid, { t: 'poll_update', poll: await pollView(p, uid) });
  }

  router.post('/chats/:id/polls', route(async (req, res) => {
    const { c } = await chatFor(req, req.params.id);
    if (c.type === 'dm') throw new Biz('polls_group_only', 400);
    if (limited('poll:' + req.user.id, 20, 3600000)) throw new Biz('rate_limited', 429);
    const b = req.body || {};
    const q = oneLine(b.question, 200);
    if (q.length < 3) throw new Biz('poll_bad_question', 400);
    const opts = [...new Set((Array.isArray(b.options) ? b.options : []).map((o) => oneLine(o, 80)).filter(Boolean))];
    if (opts.length < 2 || opts.length > 10) throw new Biz('poll_bad_options', 400);
    const hours = b.closes_in_hours == null ? null : Number(b.closes_in_hours);
    if (hours != null && !(hours >= 1 && hours <= 720)) throw new Biz('poll_bad_time', 400);
    const blocked = await sendBlock(c, req.user);
    if (blocked) throw new Biz(blocked, 403);
    let pollId;
    const out = await createMessage(c, req.user, {
      text: q, sys_kind: 'poll',
      onCreate: async (m) => {
        const p = await db.get('INSERT INTO polls(message_id,chat_id,question,multiple,anonymous,closes_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,?) RETURNING id',
          [m.id, c.id, q, !!b.multiple, b.anonymous === undefined ? true : !!b.anonymous, hours ? now() + hours * 3600e3 : null, req.user.id, now()]);
        pollId = p.id;
        for (let i = 0; i < opts.length; i++) await db.run('INSERT INTO poll_options(poll_id,pos,text) VALUES(?,?,?)', [p.id, i, opts[i]]);
      }
    });
    if (out.error) throw new Biz(out.error, 400);
    res.json({ message: out.message, poll: await pollView(await pollRow(pollId), req.user.id) });
  }));

  async function pollFor(req) {
    const p = await pollRow(toId(req.params.id) || 0);
    if (!p) throw new Biz('not_found', 404);
    const mem = await memberRow(p.chat_id, req.user.id);
    if (!mem) throw new Biz('not_found', 404);
    return { p, mem };
  }
  router.get('/polls/:id', route(async (req, res) => { const { p } = await pollFor(req); res.json({ poll: await pollView(p, req.user.id) }); }));
  router.post('/polls/:id/vote', route(async (req, res) => {
    const { p } = await pollFor(req);
    if (limited('vote:' + req.user.id, 60, 60000)) throw new Biz('rate_limited', 429);
    if (p.closed || (p.closes_at && Number(p.closes_at) <= now())) throw new Biz('poll_closed', 409);
    const ids = [...new Set((Array.isArray((req.body || {}).option_ids) ? req.body.option_ids : []).map(toId).filter(Boolean))];
    if (!p.multiple && ids.length > 1) throw new Biz('poll_single', 400);
    if (ids.length) {
      const ok = await db.all('SELECT id FROM poll_options WHERE poll_id=? AND id=ANY(?)', [p.id, ids]);
      if (ok.length !== ids.length) throw new Biz('bad_option', 400);
    }
    await db.run('DELETE FROM poll_votes WHERE poll_id=? AND user_id=?', [p.id, req.user.id]);
    for (const oid of ids) await db.run('INSERT INTO poll_votes(poll_id,option_id,user_id,created_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [p.id, oid, req.user.id, now()]);
    await pushPoll(p);
    res.json({ poll: await pollView(p, req.user.id) });
  }));
  router.post('/polls/:id/close', route(async (req, res) => {
    const { p, mem } = await pollFor(req);
    if (p.created_by !== req.user.id && !isChatAdmin(mem)) throw new Biz('chat_admin_only', 403);
    await db.run('UPDATE polls SET closed=TRUE WHERE id=?', [p.id]);
    const np = await pollRow(p.id);
    await pushPoll(np);
    res.json({ poll: await pollView(np, req.user.id) });
  }));
  router.get('/polls/:id/voters', route(async (req, res) => {
    const { p } = await pollFor(req);
    if (p.anonymous) throw new Biz('poll_anonymous', 403);
    const oid = toId(req.query.option_id) || 0;
    const rows = await db.all('SELECT v.user_id FROM poll_votes v WHERE v.poll_id=? AND v.option_id=? ORDER BY v.created_at LIMIT 100', [p.id, oid]);
    const users = (await Promise.all(rows.map((r) => getUser(r.user_id)))).filter(Boolean).map((u) => ({ id: u.id, username: u.username, display_name: u.display_name }));
    res.json({ voters: users });
  }));

  /* ============================================================ search by media kind */
  router.get('/search/media', route(async (req, res) => {
    const kind = String(req.query.kind || 'all'), q = String(req.query.q || '').trim().slice(0, 60), cid = toId(req.query.chat_id), before = toId(req.query.before);
    const KINDS = { image: "m.kind='image'", video: "m.kind='video'", file: "m.kind IN ('file','audio')", voice: "m.kind='voice'", link: "m.kind='text' AND m.text ~* 'https?://'", all: "m.kind IN ('image','video','file','audio','voice')" };
    if (!KINDS[kind]) throw new Biz('bad_kind', 400);
    const where = ['m.deleted=0', '(m.expires_at IS NULL OR m.expires_at>?)', KINDS[kind]], args = [req.user.id, now()];
    if (cid) { where.push('m.chat_id=?'); args.push(cid); }
    if (before) { where.push('m.id<?'); args.push(before); }
    if (q.length) { const like = '%' + q.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%'; where.push("(m.text ILIKE ? ESCAPE '\\' OR f.name ILIKE ? ESCAPE '\\')"); args.push(like, like); }
    const rows = await db.all('SELECT m.* FROM messages m JOIN members mem ON mem.chat_id=m.chat_id AND mem.user_id=? JOIN chats sc ON sc.id=m.chat_id AND NOT sc.secret LEFT JOIN files f ON f.id=m.file_id WHERE ' + where.join(' AND ') + ' ORDER BY m.id DESC LIMIT 40', args);
    const chats = new Map();
    res.json({
      results: await Promise.all(rows.map(async (m) => {
        if (!chats.has(m.chat_id)) chats.set(m.chat_id, await chatSummary(await db.get('SELECT * FROM chats WHERE id=?', [m.chat_id]), req.user.id));
        return { message: await msgOut(m, req.user.id), chat: chats.get(m.chat_id) };
      })), has_more: rows.length === 40
    });
  }));

  /* ============================================================= support tickets */
  const staffIds = async () => (await db.all("SELECT id FROM users WHERE rank IN ('OWNER','ADMIN','MODERATOR') AND banned=0")).map((r) => r.id);
  const ticketOut = async (t, withMsgs, forStaff) => {
    const o = { id: Number(t.id), subject: t.subject, category: t.category, category_label: TICKET_CATEGORIES[t.category] || t.category, status: t.status, created_at: Number(t.created_at), updated_at: Number(t.updated_at) };
    if (forStaff) { const u = await getUser(t.user_id); o.user = u && { id: u.id, username: u.username, display_name: u.display_name }; }
    if (withMsgs) {
      const ms = await db.all('SELECT * FROM ticket_messages WHERE ticket_id=? ORDER BY id', [t.id]);
      o.messages = await Promise.all(ms.map(async (m) => { const a = m.author_id && await getUser(m.author_id); return { id: Number(m.id), is_staff: !!m.is_staff, author: m.is_staff ? 'Поддержка' : (a ? a.display_name : ''), staff_name: forStaff && m.is_staff && a ? a.display_name : undefined, text: m.text, created_at: Number(m.created_at) }; }));
    }
    return o;
  };
  async function ownTicket(req) {
    const t = await db.get('SELECT * FROM tickets WHERE id=? AND user_id=?', [toId(req.params.id) || 0, req.user.id]);
    if (!t) throw new Biz('not_found', 404);
    return t;
  }
  router.get('/ticket-categories', (req, res) => res.json({ categories: Object.entries(TICKET_CATEGORIES).map(([id, name]) => ({ id, name })) }));
  router.post('/tickets', route(async (req, res) => {
    if (limited('ticket:' + req.user.id, 5, 3600000)) throw new Biz('rate_limited', 429);
    const b = req.body || {};
    const subject = oneLine(b.subject, 80), text = clean(b.text, 2000), category = TICKET_CATEGORIES[b.category] ? b.category : 'other';
    if (subject.length < 3) throw new Biz('ticket_bad_subject', 400);
    if (text.length < 5) throw new Biz('too_short', 400);
    if (Number((await db.get("SELECT COUNT(*) n FROM tickets WHERE user_id=? AND status<>'closed'", [req.user.id])).n) >= 5) throw new Biz('too_many_tickets', 400);
    const t = await db.get('INSERT INTO tickets(user_id,subject,category,created_at,updated_at) VALUES(?,?,?,?,?) RETURNING *', [req.user.id, subject, category, now(), now()]);
    await db.run('INSERT INTO ticket_messages(ticket_id,author_id,is_staff,text,created_at) VALUES(?,?,FALSE,?,?)', [t.id, req.user.id, text, now()]);
    for (const id of await staffIds()) {
      if (id === req.user.id) continue;
      sendTo(id, { t: 'ticket_new', id: Number(t.id) });
      if (hooks.push) hooks.push(id, { title: 'Новая заявка в поддержку', body: subject.slice(0, 60), tag: 'ticket', data: { type: 'ticket', id: String(t.id) } });
    }
    res.json({ ticket: await ticketOut(t, true) });
  }));
  router.get('/tickets', route(async (req, res) => {
    const rows = await db.all('SELECT * FROM tickets WHERE user_id=? ORDER BY updated_at DESC LIMIT 50', [req.user.id]);
    res.json({ tickets: await Promise.all(rows.map((t) => ticketOut(t))) });
  }));
  router.get('/tickets/:id', route(async (req, res) => res.json({ ticket: await ticketOut(await ownTicket(req), true) })));
  router.post('/tickets/:id/reply', route(async (req, res) => {
    const t = await ownTicket(req);
    if (t.status === 'closed') throw new Biz('ticket_closed', 409);
    if (limited('ticketr:' + req.user.id, 20, 3600000)) throw new Biz('rate_limited', 429);
    const text = clean((req.body || {}).text, 2000);
    if (text.length < 1) throw new Biz('empty', 400);
    await db.run('INSERT INTO ticket_messages(ticket_id,author_id,is_staff,text,created_at) VALUES(?,?,FALSE,?,?)', [t.id, req.user.id, text, now()]);
    await db.run("UPDATE tickets SET status='open', updated_at=? WHERE id=?", [now(), t.id]);
    for (const id of await staffIds()) if (id !== req.user.id) sendTo(id, { t: 'ticket_new', id: Number(t.id) });
    res.json({ ticket: await ticketOut(await db.get('SELECT * FROM tickets WHERE id=?', [t.id]), true) });
  }));
  router.post('/tickets/:id/close', route(async (req, res) => {
    const t = await ownTicket(req);
    await db.run("UPDATE tickets SET status='closed', updated_at=? WHERE id=?", [now(), t.id]);
    res.json({ ticket: await ticketOut(await db.get('SELECT * FROM tickets WHERE id=?', [t.id]), true) });
  }));

  // staff side (platform OWNER, ADMIN, MODERATOR: the permission reports.manage)
  router.get('/staff/tickets', need('reports.manage'), route(async (req, res) => {
    const st = String(req.query.status || 'open');
    const rows = await db.all(st === 'all' ? 'SELECT * FROM tickets ORDER BY updated_at DESC LIMIT 100' : 'SELECT * FROM tickets WHERE status=? ORDER BY updated_at DESC LIMIT 100', st === 'all' ? [] : [['open', 'answered', 'closed'].includes(st) ? st : 'open']);
    res.json({ tickets: await Promise.all(rows.map((t) => ticketOut(t, false, true))) });
  }));
  router.get('/staff/tickets/:id', need('reports.manage'), route(async (req, res) => {
    const t = await db.get('SELECT * FROM tickets WHERE id=?', [toId(req.params.id) || 0]);
    if (!t) throw new Biz('not_found', 404);
    res.json({ ticket: await ticketOut(t, true, true) });
  }));
  router.post('/staff/tickets/:id/reply', need('reports.manage'), route(async (req, res) => {
    const t = await db.get('SELECT * FROM tickets WHERE id=?', [toId(req.params.id) || 0]);
    if (!t) throw new Biz('not_found', 404);
    if (t.user_id === req.user.id) throw new Biz('own_ticket', 403);         // nobody answers their own ticket
    const b = req.body || {}, text = clean(b.text, 2000);
    if (text.length < 1) throw new Biz('empty', 400);
    await db.run('INSERT INTO ticket_messages(ticket_id,author_id,is_staff,text,created_at) VALUES(?,?,TRUE,?,?)', [t.id, req.user.id, text, now()]);
    const status = b.close ? 'closed' : 'answered';
    await db.run('UPDATE tickets SET status=?, assigned_to=COALESCE(assigned_to,?), updated_at=? WHERE id=?', [status, req.user.id, now(), t.id]);
    await ctx.audit(req, 'ticket.reply', { details: '#' + t.id + ' ' + status });
    sendTo(t.user_id, { t: 'ticket_update', id: Number(t.id), status });
    if (hooks.push) hooks.push(t.user_id, { title: 'Ответ поддержки', body: t.subject.slice(0, 60), tag: 'ticket' + t.id, data: { type: 'ticket', id: String(t.id) } });
    res.json({ ticket: await ticketOut(await db.get('SELECT * FROM tickets WHERE id=?', [t.id]), true, true) });
  }));
  router.post('/staff/tickets/:id/status', need('reports.manage'), route(async (req, res) => {
    const st = (req.body || {}).status;
    if (!['open', 'answered', 'closed'].includes(st)) throw new Biz('bad_status', 400);
    const t = await db.get('UPDATE tickets SET status=?, updated_at=? WHERE id=? RETURNING *', [st, now(), toId(req.params.id) || 0]);
    if (!t) throw new Biz('not_found', 404);
    await ctx.audit(req, 'ticket.status', { details: '#' + t.id + ' ' + st });
    sendTo(t.user_id, { t: 'ticket_update', id: Number(t.id), status: st });
    res.json({ ticket: await ticketOut(t, true, true) });
  }));
};
module.exports.WALLPAPERS = WALLPAPERS;
module.exports.TICKET_CATEGORIES = TICKET_CATEGORIES;
