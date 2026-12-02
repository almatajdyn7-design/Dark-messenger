'use strict';
// Streak display, DARK level (XP), achievements, daily missions, themes, rich status, DARK ID and QR profile lookup.
// Every coin and XP change happens on the server, inside a transaction. The client can not award itself anything.
const G = require('./progress');

module.exports = function social(ctx) {
  const { db, router, limited, getUser, sendTo, isContact, isBlocked, toId, now, hooks, userPub, audit } = ctx;
  const { Biz, route, addCoins, dayNum } = hooks;   // economy.js is mounted first and publishes these

  /* ------------------------------------------------------------ XP and counters */
  // `q` is a transaction or the plain db. XP can not go negative and a level-up is announced to the user's devices.
  async function awardXp(q, userId, amount) {
    const r = await q.get('UPDATE users SET xp=xp+? WHERE id=? RETURNING xp', [amount, userId]);
    if (!r) return null;
    const before = G.levelOf(r.xp - amount), after = G.levelOf(r.xp);
    if (after > before) sendTo(userId, { t: 'reward', kind: 'level', level: after });
    return { xp: r.xp, level: after };
  }
  hooks.awardXp = awardXp;

  async function bump(q, userId, key, by, day) {
    const r = await q.get('INSERT INTO daily_counters(user_id,day,key,n) VALUES(?,?,?,?) ON CONFLICT (user_id,day,key) DO UPDATE SET n=daily_counters.n+excluded.n RETURNING n',
      [userId, day === undefined ? dayNum() : day, key, by || 1]);
    return r.n;
  }

  /* ------------------------------------------------------------ achievements */
  async function gatherStats(userId) {
    const u = await getUser(userId);
    const one = async (sql, p) => (await db.get(sql, p)).n;
    const g = await db.get('SELECT COUNT(*) owned, COUNT(DISTINCT type_id) types, COUNT(*) FILTER (WHERE upgraded) upg FROM gifts WHERE owner_id=?', [userId]);
    return {
      friends: await one("SELECT COUNT(*) n FROM contacts WHERE user_id=? AND status='accepted'", [userId]),
      msg_count: u.msg_count, best_streak: u.best_streak, level: G.levelOf(u.xp),
      gifts_owned: g.owned, gift_types_owned: g.types, upgraded: g.upg,
      gift_types_total: await one('SELECT COUNT(*) n FROM gift_types WHERE active', []),
      gifts_sent: await one("SELECT COUNT(*) n FROM gift_events WHERE kind IN ('mint','send') AND from_user=? AND to_user<>from_user", [userId]),
      missions_done: await one('SELECT COUNT(*) n FROM daily_counters WHERE user_id=? AND claimed AND key=ANY(?)', [userId, G.MISSIONS.map((m) => m.code)]),
      has_avatar: !!u.avatar_file,
      qr_friends: (await db.get("SELECT n FROM daily_counters WHERE user_id=? AND day=-1 AND key='qr_friend'", [userId]) || { n: 0 }).n,
      themes_bought: await one('SELECT COUNT(*) n FROM user_themes WHERE user_id=?', [userId]),
      bots_made: await one('SELECT COUNT(*) n FROM bots WHERE owner_id=?', [userId])
    };
  }

  // Unlocks everything that is now reached. The primary key makes a second unlock (and a second payout) impossible.
  async function checkAchievements(userId) {
    for (let pass = 0; pass < 3; pass++) {
      const s = await gatherStats(userId);
      const have = new Set((await db.all('SELECT code FROM achievements_unlocked WHERE user_id=?', [userId])).map((r) => r.code));
      let any = false;
      for (const a of G.ACHIEVEMENTS) {
        if (have.has(a.code)) continue;
        const [cur, target] = a.prog(s);
        if (cur < target) continue;
        const coins = await db.tx(async (q) => {
          const r = await q.get('INSERT INTO achievements_unlocked(user_id,code,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING code', [userId, a.code, now()]);
          if (!r) return null;
          const bal = a.reward ? await addCoins(q, userId, a.reward, 'achievement', a.code) : (await q.get('SELECT coins FROM users WHERE id=?', [userId])).coins;
          await awardXp(q, userId, G.XP.achievement);
          return bal;
        });
        if (coins !== null) { any = true; sendTo(userId, { t: 'reward', kind: 'achievement', code: a.code, name: a.name, icon: a.icon, coins: a.reward }); sendTo(userId, { t: 'wallet', coins }); }
      }
      if (!any) break;
    }
  }

  // Game events from the rest of the server. Never throws and never blocks the request that caused it.
  async function handle(userId, kind, d) {
    const u = await getUser(userId);
    if (!u || u.is_bot) return;
    switch (kind) {
      case 'message': {
        const r = await db.get('UPDATE users SET msg_count=msg_count+1 WHERE id=? RETURNING msg_count', [userId]);
        if (d.dm) await bump(db, userId, 'msg', 1);
        if (await bump(db, userId, 'xp_msg', 1) <= G.XP.message_daily_cap) await awardXp(db, userId, G.XP.message);   // chatting earns a little XP, capped per day
        if (![100, 1000].includes(r.msg_count) && r.msg_count % 20 !== 0) return;
        break;
      }
      case 'react': await bump(db, userId, 'react', 1); return;
      case 'gift_sent': await bump(db, userId, 'gift', 1); await awardXp(db, userId, G.XP.gift_sent); break;
      case 'friend':
        await bump(db, userId, 'friend', 1); await awardXp(db, userId, G.XP.friend);
        if (d.via === 'qr') await bump(db, userId, 'qr_friend', 1, -1);
        break;
      case 'qr_request': await bump(db, userId, 'qr_friend', 1, -1); break;
      case 'daily': await bump(db, userId, 'daily', 1); break;
      default: break;     // avatar, gift_changed, theme, bot: only the achievement check
    }
    await checkAchievements(userId);
  }
  hooks.event = (userId, kind, data) => { handle(userId, kind, data || {}).catch((e) => console.error('[progress] ' + kind + ':', e.message)); };
  hooks.eventAndWait = (userId, kind, data) => handle(userId, kind, data || {});   // for tests

  /* ------------------------------------------------------------ progress, achievements, missions */
  async function progressOut(u) {
    const unlocked = (await db.get('SELECT COUNT(*) n FROM achievements_unlocked WHERE user_id=?', [u.id])).n;
    return Object.assign(G.levelInfo(u.xp), {
      streak: hooks.streakOut(u), coins: u.coins, dark_id: u.dark_id, theme: u.theme,
      achievements: { unlocked, total: G.ACHIEVEMENTS.length }
    });
  }
  router.get('/me/progress', route(async (req, res) => res.json(await progressOut(await getUser(req.user.id)))));

  router.get('/achievements', route(async (req, res) => {
    const s = await gatherStats(req.user.id);
    const have = new Map((await db.all('SELECT code,created_at FROM achievements_unlocked WHERE user_id=?', [req.user.id])).map((r) => [r.code, r.created_at]));
    res.json({ achievements: G.ACHIEVEMENTS.map((a) => { const [cur, target] = a.prog(s); return { code: a.code, icon: a.icon, name: a.name, descr: a.descr, reward: a.reward, progress: Math.min(cur, target), target, unlocked_at: have.get(a.code) || null }; }) });
  }));

  router.get('/missions', route(async (req, res) => {
    const u = await getUser(req.user.id), today = dayNum();
    const rows = await db.all('SELECT day,key,n,claimed FROM daily_counters WHERE user_id=? AND day IN (?,-1)', [u.id, today]);
    const missions = G.MISSIONS.map((m) => {
      const row = rows.find((r) => r.key === m.code && r.day === (m.once ? -1 : today));
      const n = m.code === 'avatar' ? (u.avatar_file ? 1 : 0) : (row ? row.n : 0);
      return { code: m.code, icon: m.icon, name: m.name, descr: m.descr, target: m.target, reward: m.reward, once: !!m.once, progress: Math.min(n, m.target), done: n >= m.target, claimed: !!(row && row.claimed) };
    });
    res.json({ missions, resets_at: hooks.nextDayAt(), xp_reward: G.XP.mission });
  }));
  router.post('/missions/:code/claim', route(async (req, res) => {
    if (limited('mission:' + req.user.id, 30, 60000)) throw new Biz('rate_limited', 429);
    const m = G.MISSIONS.find((x) => x.code === req.params.code);
    if (!m) throw new Biz('not_found', 404);
    const u = await getUser(req.user.id), day = m.once ? -1 : dayNum();
    const coins = await db.tx(async (q) => {
      if (m.code === 'avatar') {
        if (!u.avatar_file) throw new Biz('not_done', 409);
        await q.run('INSERT INTO daily_counters(user_id,day,key,n) VALUES(?,?,?,1) ON CONFLICT DO NOTHING', [u.id, day, m.code]);
      }
      // the claim flag is flipped by the same UPDATE that checks progress: two parallel taps pay once
      const r = await q.get('UPDATE daily_counters SET claimed=TRUE WHERE user_id=? AND day=? AND key=? AND claimed=FALSE AND n>=? RETURNING n', [u.id, day, m.code, m.target]);
      if (!r) {
        const ex = await q.get('SELECT claimed FROM daily_counters WHERE user_id=? AND day=? AND key=?', [u.id, day, m.code]);
        throw new Biz(ex && ex.claimed ? 'already_claimed' : 'not_done', 409);
      }
      const bal = await addCoins(q, u.id, m.reward, 'mission', m.code);
      await awardXp(q, u.id, G.XP.mission);
      return bal;
    });
    sendTo(u.id, { t: 'wallet', coins });
    hooks.event(u.id, 'mission_done');
    res.json({ coins, reward: m.reward });
  }));

  /* ------------------------------------------------------------ themes */
  const staffFree = (u) => u.rank !== 'USER';
  const owns = (u, t, bought) => t.price === 0 || bought.has(t.id) || (!!t.basic && staffFree(u));
  async function themeList(u) {
    const bought = new Set((await db.all('SELECT theme_id FROM user_themes WHERE user_id=?', [u.id])).map((r) => r.theme_id));
    return G.THEMES.map((t) => ({ id: t.id, name: t.name, price: t.price, rarity: t.rarity, rarity_label: G.RARITY_LABEL[t.rarity], accent: t.accent, bg: t.bg, owned: owns(u, t, bought), active: u.theme === t.id, free_for_staff: !!t.basic }));
  }
  router.get('/themes', route(async (req, res) => res.json({ themes: await themeList(await getUser(req.user.id)) })));
  router.post('/themes/:id/buy', route(async (req, res) => {
    const t = G.themeById(req.params.id);
    if (!t) throw new Biz('not_found', 404);
    if (limited('themebuy:' + req.user.id, 20, 600000)) throw new Biz('rate_limited', 429);
    const u = await getUser(req.user.id);
    const coins = await db.tx(async (q) => {
      const ex = await q.get('SELECT 1 FROM user_themes WHERE user_id=? AND theme_id=?', [u.id, t.id]);
      if (ex || t.price === 0 || (t.basic && staffFree(u))) throw new Biz('already_owned', 409);
      const bal = await addCoins(q, u.id, -t.price, 'theme', t.id);
      await q.run('INSERT INTO user_themes(user_id,theme_id,created_at) VALUES(?,?,?)', [u.id, t.id, now()]);
      return bal;
    });
    sendTo(u.id, { t: 'wallet', coins });
    hooks.event(u.id, 'theme');
    res.json({ coins, themes: await themeList(await getUser(u.id)) });
  }));
  router.post('/themes/:id/apply', route(async (req, res) => {
    const t = G.themeById(req.params.id);
    if (!t) throw new Biz('not_found', 404);
    const u = await getUser(req.user.id);
    const bought = new Set((await db.all('SELECT theme_id FROM user_themes WHERE user_id=?', [u.id])).map((r) => r.theme_id));
    if (!owns(u, t, bought)) throw new Biz('theme_locked', 403);
    await db.run('UPDATE users SET theme=? WHERE id=?', [t.id, u.id]);
    sendTo(u.id, { t: 'me_update' });
    res.json({ theme: t.id, themes: await themeList(await getUser(u.id)) });
  }));

  /* ------------------------------------------------------------ status */
  const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
  router.put('/me/status', route(async (req, res) => {
    const b = req.body || {};
    if (b.clear) {
      await db.run("UPDATE users SET status_text='', status_emoji='', status_color='', status_file=NULL, status_until=NULL WHERE id=?", [req.user.id]);
      return res.json({ ok: true });
    }
    const text = clean(b.text, 60);
    const emoji = [...clean(b.emoji, 20)].slice(0, 4).join('');
    const color = b.color ? String(b.color) : '';
    if (color && !G.STATUS_COLORS.includes(color)) throw new Biz('bad_color', 400);
    if (!text && !emoji && !b.photo_file_id) throw new Biz('empty', 400);
    const ttl = b.ttl_hours == null ? 24 : Number(b.ttl_hours);
    if (!Number.isFinite(ttl) || ttl < 0 || ttl > 168) throw new Biz('bad_ttl', 400);
    let photo = null;
    if (b.photo_file_id) {
      photo = await db.get("SELECT id FROM files WHERE id=? AND owner_id=? AND mime IN ('image/png','image/jpeg','image/webp','image/gif')", [String(b.photo_file_id).slice(0, 64), req.user.id]);
      if (!photo) throw new Biz('bad_file', 400);
    }
    await db.run('UPDATE users SET status_text=?, status_emoji=?, status_color=?, status_file=?, status_until=? WHERE id=?',
      [text, emoji, color, photo ? photo.id : null, ttl ? now() + ttl * 3600000 : null, req.user.id]);
    for (const row of await db.all("SELECT contact_id id FROM contacts WHERE user_id=? AND status='accepted'", [req.user.id])) sendTo(row.id, { t: 'contacts_update' });
    res.json({ user: await userPub(await getUser(req.user.id), req.user.id) });
  }));

  // The photo of a status is shown to friends and to its owner only.
  router.get('/users/:id/status-photo', route(async (req, res) => {
    const id = toId(req.params.id), u = id && await getUser(id);
    if (!u || u.banned || !u.status_file || (u.status_until && u.status_until < now())) throw new Biz('not_found', 404);
    if (u.id !== req.user.id && !await isContact(u.id, req.user.id)) throw new Biz('not_found', 404);
    const f = await db.get('SELECT mime,data FROM files WHERE id=?', [u.status_file]);
    if (!f) throw new Biz('not_found', 404);
    res.setHeader('Content-Type', f.mime); res.setHeader('Cache-Control', 'private, max-age=300'); res.end(f.data);
  }));

  /* ------------------------------------------------------------ DARK ID, QR */
  router.get('/users/by-dark-id/:did', route(async (req, res) => {
    const did = toId(String(req.params.did).replace(/^#/, ''));
    const u = did && await db.get('SELECT * FROM users WHERE dark_id=?', [did]);
    if (!u || u.banned || await isBlocked(u.id, req.user.id)) throw new Biz('not_found', 404);
    res.json({ user: await userPub(u, req.user.id) });
  }));
  // The QR code of a profile holds only the public DARK ID. Scanning it opens the profile; nothing is added without a tap.
  router.get('/me/qr', route(async (req, res) => {
    const u = await getUser(req.user.id);
    res.json({ payload: 'darkmessenger://u/' + u.dark_id, dark_id: u.dark_id, username: u.username });
  }));
  router.post('/qr/resolve', route(async (req, res) => {
    if (limited('qr:' + req.user.id, 60, 60000)) throw new Biz('rate_limited', 429);
    const m = /^darkmessenger:\/\/u\/(\d{4,12})$/.exec(String((req.body || {}).payload || '').trim());
    if (!m) throw new Biz('bad_qr', 400);
    const u = await db.get('SELECT * FROM users WHERE dark_id=?', [Number(m[1])]);
    if (!u || u.banned || await isBlocked(u.id, req.user.id)) throw new Biz('not_found', 404);
    res.json({ user: await userPub(u, req.user.id), self: u.id === req.user.id });
  }));

  /* ------------------------------------------------------------ public profile extras */
  router.get('/users/:id/profile', route(async (req, res) => {
    const id = toId(req.params.id), u = id && await getUser(id);
    if (!u || u.banned) throw new Biz('not_found', 404);
    const badges = (await db.all('SELECT code FROM achievements_unlocked WHERE user_id=? ORDER BY created_at DESC LIMIT 12', [u.id]))
      .map((r) => G.ACHIEVEMENTS.find((a) => a.code === r.code)).filter(Boolean).map((a) => ({ code: a.code, icon: a.icon, name: a.name }));
    const gifts = await db.all('SELECT gt.rarity, g.upgraded, g.attrs FROM gifts g JOIN gift_types gt ON gt.id=g.type_id WHERE g.owner_id=? AND g.show_in_profile', [u.id]);
    const byRarity = { common: 0, rare: 0, epic: 0, legendary: 0 };
    for (const g of gifts) byRarity[g.upgraded && g.attrs && g.attrs.tier ? g.attrs.tier : g.rarity]++;
    res.json({
      level: G.levelInfo(u.xp), streak: hooks.streakOut(u).current, best_streak: u.best_streak, dark_id: u.dark_id, theme: u.theme,
      badges, gifts: { total: gifts.length, by_rarity: byRarity }, joined: u.created_at
    });
  }));
};
