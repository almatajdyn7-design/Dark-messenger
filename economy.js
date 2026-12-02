'use strict';
// DARK coins, gifts and collectible items ("NFT" in the sense of unique numbered items inside the app).
// Nothing here touches real money or a blockchain: coins are free, cannot be bought and cannot be cashed out.
const crypto = require('crypto');
const G = require('./progress');

module.exports = function economy(ctx) {
  const { db, router, fail, limited, getUser, sendTo, isBlocked, isContact, createMessage, getOrCreateDm, audit, need, toId, now, P, hooks, envNum } = ctx;

  const DAILY_COINS = 1;
  const RESET_OFFSET_MIN = () => envNum('DAILY_RESET_OFFSET_MIN', 300);   // the "day" changes at local midnight; default UTC+5 (Almaty)
  const MARKET_FEE_PERCENT = () => envNum('MARKET_FEE_PERCENT', 5);       // coins taken out of the economy on every resale
  const MAX_PRICE = 100000;
  const RARITIES = G.RARITIES;
  const SHAPES = ['bolt', 'screen', 'chip', 'shield', 'core', 'crown', 'orb', 'cube'];

  class Biz extends Error { constructor(code, status) { super(code); this.code = code; this.status = status || 400; } }
  // Wraps a route: business errors become clean JSON, anything else goes to the global handler.
  const route = (fn) => async (req, res, next) => {
    try { await fn(req, res); } catch (e) { if (e instanceof Biz) return fail(res, e.status, e.code); next(e); }
  };

  const dayNum = (t) => Math.floor(((t === undefined ? now() : t) + RESET_OFFSET_MIN() * 60000) / 86400000);
  const nextDayAt = () => (dayNum() + 1) * 86400000 - RESET_OFFSET_MIN() * 60000;

  // Changes a balance inside a transaction. The UPDATE fails when the result would be negative, so no overdraft is possible.
  async function addCoins(q, userId, delta, reason, ref) {
    const r = await q.get('UPDATE users SET coins=coins+? WHERE id=? AND coins+?>=0 RETURNING coins', [delta, userId, delta]);
    if (!r) throw new Biz('not_enough_coins', 402);
    await q.run('INSERT INTO coin_ledger(user_id,delta,balance_after,reason,ref,created_at) VALUES(?,?,?,?,?,?)', [userId, delta, r.coins, reason, String(ref || ''), now()]);
    return r.coins;
  }
  const pushWallet = (userId, coins) => sendTo(userId, { t: 'wallet', coins });
  // shared with social.js, moderation.js and bots.js
  hooks.addCoins = addCoins; hooks.dayNum = dayNum; hooks.nextDayAt = nextDayAt; hooks.Biz = Biz; hooks.route = route; hooks.pushWallet = pushWallet;
  const fire = (userId, kind, data) => { if (hooks.event) hooks.event(userId, kind, data); };

  /* ------------------------------------------------------------ rolling attributes */
  // [name, per-mille chance]. Rarer = smaller number. The server rolls them; clients can not influence the result.
  const MODELS = [['Нейро', 220], ['Матрица', 200], ['Квант', 170], ['Сетка', 150], ['Пульс', 110], ['Фантом', 80], ['Вихрь', 50], ['Кристалл', 20]];
  const BACKDROPS = [['Чёрная бездна', 230, 135], ['Лесной код', 200, 120], ['Кислота', 170, 95], ['Мята', 140, 160], ['Лёд', 110, 185], ['Закат', 80, 30], ['Ультрафиолет', 50, 275], ['Золото', 20, 48]];
  const SYMBOLS = [['Гекс', 240], ['Глаз', 200], ['Молния', 180], ['Кольцо', 160], ['Волна', 120], ['Крест', 70], ['Корона', 30]];
  function roll(list) {
    const total = list.reduce((a, x) => a + x[1], 0);
    let n = crypto.randomInt(total);
    for (const x of list) { if (n < x[1]) return x; n -= x[1]; }
    return list[0];
  }
  function rollAttrs() {
    const m = roll(MODELS), b = roll(BACKDROPS), s = roll(SYMBOLS);
    const tot = (x) => x.reduce((a, y) => a + y[1], 0);
    // chance that a random item has exactly this combination, in percent
    const p = (m[1] / tot(MODELS)) * (b[1] / tot(BACKDROPS)) * (s[1] / tot(SYMBOLS)) * 100;
    const tier = p < 0.03 ? 'legendary' : p < 0.2 ? 'epic' : p < 1 ? 'rare' : 'common';
    return { model: { name: m[0], per_mille: Math.round(m[1] / tot(MODELS) * 1000) }, backdrop: { name: b[0], hue: b[2], per_mille: Math.round(b[1] / tot(BACKDROPS) * 1000) }, symbol: { name: s[0], per_mille: Math.round(s[1] / tot(SYMBOLS) * 1000) }, chance_percent: Math.round(p * 1000) / 1000, tier };
  }

  /* ------------------------------------------------------------ output shapes */
  const typeOut = (t) => ({ id: t.id, slug: t.slug, rarity: t.rarity, rarity_label: G.RARITY_LABEL[t.rarity], name: t.name, descr: t.descr, shape: t.shape, hue: t.hue, price: t.price, upgrade_price: t.upgrade_price, supply: t.supply, minted: t.minted, left: t.supply == null ? null : t.supply - t.minted, active: t.active });
  const miniUser = (u) => u ? { id: u.id, username: u.username, display_name: u.display_name, has_avatar: !!u.avatar_file } : null;
  async function giftOut(id, withHistory) {
    const g = await db.get('SELECT * FROM gifts WHERE id=?', [id]);
    if (!g) return null;
    const t = await db.get('SELECT * FROM gift_types WHERE id=?', [g.type_id]);
    const out = {
      id: g.id, serial_no: g.serial_no, type: typeOut(t), upgraded: g.upgraded, attrs: g.attrs, list_price: g.list_price, show_in_profile: g.show_in_profile, note: g.note,
      owner: miniUser(await getUser(g.owner_id)), from: miniUser(g.from_user_id ? await getUser(g.from_user_id) : null), created_at: g.created_at, upgraded_at: g.upgraded_at
    };
    if (withHistory) {
      const ev = await db.all('SELECT kind,from_user,to_user,price,created_at FROM gift_events WHERE gift_id=? ORDER BY id', [g.id]);
      out.history = await Promise.all(ev.map(async (e) => ({ kind: e.kind, price: e.price, created_at: e.created_at, from: miniUser(e.from_user ? await getUser(e.from_user) : null), to: miniUser(e.to_user ? await getUser(e.to_user) : null) })));
    }
    return out;
  }
  hooks.giftOut = giftOut;

  /* ------------------------------------------------------------ wallet */
  const streakOut = (u) => {
    const today = dayNum();
    const alive = u.last_daily_day === today || u.last_daily_day === today - 1;
    const cur = alive ? u.streak : 0;
    return { current: cur, best: u.best_streak, claimed_today: u.last_daily_day === today, at_risk: u.last_daily_day === today - 1, next_bonus: G.nextStreakBonus(cur), bonuses: G.STREAK_BONUS };
  };
  hooks.streakOut = streakOut;
  router.get('/wallet', route(async (req, res) => {
    const u = await getUser(req.user.id);
    const can = u.last_daily_day < dayNum();
    const ledger = await db.all('SELECT delta,balance_after,reason,ref,created_at FROM coin_ledger WHERE user_id=? ORDER BY id DESC LIMIT 30', [u.id]);
    res.json({ coins: u.coins, daily: { amount: DAILY_COINS, can_claim: can, next_at: can ? null : nextDayAt() }, streak: streakOut(u), ledger });
  }));

  // One claim per calendar day. The row is locked, so two parallel requests can not both pay out.
  // A streak continues when the previous claim was yesterday; a missed day starts it again from 1.
  router.post('/wallet/daily', route(async (req, res) => {
    if (limited('daily:' + req.user.id, 10, 60000)) throw new Biz('rate_limited', 429);
    const today = dayNum();
    const out = await db.tx(async (q) => {
      const u = await q.get('SELECT last_daily_day, streak, best_streak FROM users WHERE id=? FOR UPDATE', [req.user.id]);
      if (!u || u.last_daily_day >= today) return null;
      const streak = u.last_daily_day === today - 1 ? u.streak + 1 : 1;
      await q.run('UPDATE users SET last_daily_day=?, streak=?, best_streak=GREATEST(best_streak,?) WHERE id=?', [today, streak, streak, req.user.id]);
      let coins = await addCoins(q, req.user.id, DAILY_COINS, 'daily', String(today));
      const bonus = G.STREAK_BONUS[streak] || 0;
      if (bonus) coins = await addCoins(q, req.user.id, bonus, 'streak_bonus', streak + ' days');
      if (hooks.awardXp) await hooks.awardXp(q, req.user.id, G.XP.daily);
      return { coins, streak, bonus };
    });
    if (out === null) throw new Biz('already_claimed', 409);
    pushWallet(req.user.id, out.coins);
    fire(req.user.id, 'daily');
    const nu = await getUser(req.user.id);
    res.json({ coins: out.coins, added: DAILY_COINS, bonus: out.bonus, streak: streakOut(nu), next_at: nextDayAt() });
  }));

  /* ------------------------------------------------------------ catalogue */
  router.get('/gifts/types', route(async (req, res) => {
    const all = P.can(req.user, 'gifts.manage');
    const rows = await db.all('SELECT * FROM gift_types ' + (all ? '' : 'WHERE active ') + 'ORDER BY price, id');
    res.json({ types: rows.map(typeOut), fee_percent: MARKET_FEE_PERCENT() });
  }));

  // Who may receive a gift from `me`: the same rules as for a message.
  async function checkRecipient(me, to) {
    if (!to || to.banned || to.is_bot) throw new Biz('not_found', 404);
    if (await isBlocked(to.id, me.id) || await isBlocked(me.id, to.id)) throw new Biz('blocked', 403);
    if (to.priv_who_can_message === 'contacts' && !await isContact(to.id, me.id)) throw new Biz('contacts_only', 403);
  }
  const cleanNote = (v) => String(v || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 140);

  // Writes the gift into the chat of the two people and tells the receiver.
  async function announceGift(from, to, giftId, note) {
    const chat = await getOrCreateDm(from, to);
    await createMessage(chat, from, { text: note, gift_id: giftId });
  }

  router.post('/gifts/buy', route(async (req, res) => {
    const b = req.body || {};
    const typeId = toId(b.type_id);
    if (!typeId) throw new Biz('bad_request', 400);
    if (limited('giftbuy:' + req.user.id, 30, 600000)) throw new Biz('rate_limited', 429);
    const toSelf = b.to_user_id == null || Number(b.to_user_id) === req.user.id;
    const to = toSelf ? req.user : await getUser(b.to_user_id);
    if (!toSelf) await checkRecipient(req.user, to);
    const note = toSelf ? '' : cleanNote(b.note);
    const gift = await db.tx(async (q) => {
      // the counter is raised under a row lock, so the last copy can only be sold once and serial numbers never repeat
      const t = await q.get('UPDATE gift_types SET minted=minted+1 WHERE id=? AND active AND (supply IS NULL OR minted<supply) RETURNING *', [typeId]);
      if (!t) {
        const ex = await q.get('SELECT active FROM gift_types WHERE id=?', [typeId]);
        throw new Biz(ex && ex.active ? 'sold_out' : 'not_found', ex && ex.active ? 409 : 404);
      }
      await addCoins(q, req.user.id, -t.price, 'gift_buy', t.slug + '#' + t.minted);
      const g = await q.get('INSERT INTO gifts(type_id,serial_no,owner_id,from_user_id,note,created_at) VALUES(?,?,?,?,?,?) RETURNING id', [t.id, t.minted, to.id, toSelf ? null : req.user.id, note, now()]);
      await q.run("INSERT INTO gift_events(gift_id,kind,from_user,to_user,price,created_at) VALUES(?, 'mint', ?, ?, ?, ?)", [g.id, req.user.id, to.id, t.price, now()]);
      return g;
    });
    if (!toSelf) { try { await announceGift(req.user, to, gift.id, note); } catch (e) { console.error('[gifts] announce failed:', e.message); } fire(req.user.id, 'gift_sent'); }
    fire(to.id, 'gift_changed');
    pushWallet(req.user.id, (await getUser(req.user.id)).coins);
    res.json({ gift: await giftOut(gift.id), coins: (await getUser(req.user.id)).coins });
  }));

  /* ------------------------------------------------------------ my items */
  router.get('/gifts/mine', route(async (req, res) => {
    const rows = await db.all('SELECT id FROM gifts WHERE owner_id=? ORDER BY id DESC LIMIT 300', [req.user.id]);
    res.json({ gifts: await Promise.all(rows.map((r) => giftOut(r.id))) });
  }));
  // A public profile only shows what its owner chose to show.
  router.get('/users/:id/gifts', route(async (req, res) => {
    const id = toId(req.params.id);
    const u = id && await getUser(id);
    if (!u || u.banned) throw new Biz('not_found', 404);
    const rows = await db.all('SELECT id FROM gifts WHERE owner_id=? AND show_in_profile ORDER BY id DESC LIMIT 100', [u.id]);
    res.json({ gifts: await Promise.all(rows.map((r) => giftOut(r.id))) });
  }));

  router.get('/gifts/market', route(async (req, res) => {
    const typeId = toId(req.query.type_id);
    const sort = req.query.sort === 'new' ? 'g.upgraded_at DESC' : 'g.list_price ASC, g.id';
    const rows = await db.all('SELECT g.id FROM gifts g WHERE g.list_price IS NOT NULL ' + (typeId ? 'AND g.type_id=? ' : '') + 'ORDER BY ' + sort + ' LIMIT 60', typeId ? [typeId] : []);
    res.json({ gifts: await Promise.all(rows.map((r) => giftOut(r.id))), fee_percent: MARKET_FEE_PERCENT() });
  }));

  router.get('/gifts/:id', route(async (req, res) => {
    const id = toId(req.params.id);
    const g = id && await db.get('SELECT * FROM gifts WHERE id=?', [id]);
    if (!g) throw new Biz('not_found', 404);
    const mine = g.owner_id === req.user.id || g.from_user_id === req.user.id;
    if (!mine && !g.show_in_profile && g.list_price == null) throw new Biz('not_found', 404);
    res.json({ gift: await giftOut(g.id, true) });
  }));

  async function myGift(q, req, forUpdate) {
    const id = toId(req.params.id);
    const g = id && await q.get('SELECT * FROM gifts WHERE id=? AND owner_id=?' + (forUpdate ? ' FOR UPDATE' : ''), [id, req.user.id]);
    if (!g) throw new Biz('not_found', 404);
    return g;
  }

  router.patch('/gifts/:id', route(async (req, res) => {
    const g = await myGift(db, req);
    await db.run('UPDATE gifts SET show_in_profile=? WHERE id=?', [!!(req.body || {}).show_in_profile, g.id]);
    res.json({ gift: await giftOut(g.id) });
  }));

  // Upgrade: pay once, the server rolls a random model, backdrop and symbol. The result is permanent.
  router.post('/gifts/:id/upgrade', route(async (req, res) => {
    if (limited('upg:' + req.user.id, 20, 600000)) throw new Biz('rate_limited', 429);
    const id = await db.tx(async (q) => {
      const g = await myGift(q, req, true);
      if (g.upgraded) throw new Biz('already_upgraded', 409);
      if (g.list_price != null) throw new Biz('listed', 409);
      const t = await q.get('SELECT * FROM gift_types WHERE id=?', [g.type_id]);
      await addCoins(q, req.user.id, -t.upgrade_price, 'gift_upgrade', t.slug + '#' + g.serial_no);
      await q.run('UPDATE gifts SET upgraded=TRUE, attrs=?::jsonb, upgraded_at=? WHERE id=?', [JSON.stringify(rollAttrs()), now(), g.id]);
      await q.run("INSERT INTO gift_events(gift_id,kind,from_user,to_user,price,created_at) VALUES(?, 'upgrade', ?, ?, ?, ?)", [g.id, req.user.id, req.user.id, t.upgrade_price, now()]);
      return g.id;
    });
    const coins = (await getUser(req.user.id)).coins;
    pushWallet(req.user.id, coins);
    fire(req.user.id, 'gift_changed');
    res.json({ gift: await giftOut(id, true), coins });
  }));

  router.post('/gifts/:id/transfer', route(async (req, res) => {
    if (limited('giftsend:' + req.user.id, 30, 600000)) throw new Biz('rate_limited', 429);
    const to = await getUser((req.body || {}).to_user_id);
    if (!to || to.id === req.user.id) throw new Biz('not_found', 404);
    await checkRecipient(req.user, to);
    const note = cleanNote((req.body || {}).note);
    const id = await db.tx(async (q) => {
      const g = await myGift(q, req, true);
      if (g.list_price != null) throw new Biz('listed', 409);
      await q.run('UPDATE gifts SET owner_id=?, from_user_id=?, note=?, show_in_profile=TRUE WHERE id=?', [to.id, req.user.id, note, g.id]);
      await q.run("INSERT INTO gift_events(gift_id,kind,from_user,to_user,created_at) VALUES(?, 'send', ?, ?, ?)", [g.id, req.user.id, to.id, now()]);
      return g.id;
    });
    try { await announceGift(req.user, to, id, note); } catch (e) { console.error('[gifts] announce failed:', e.message); }
    fire(req.user.id, 'gift_sent'); fire(to.id, 'gift_changed'); fire(req.user.id, 'gift_changed');
    res.json({ gift: await giftOut(id) });
  }));

  /* ------------------------------------------------------------ market */
  router.post('/gifts/:id/list', route(async (req, res) => {
    const price = Number((req.body || {}).price);
    if (!Number.isInteger(price) || price < 1 || price > MAX_PRICE) throw new Biz('bad_price', 400);
    const id = await db.tx(async (q) => {
      const g = await myGift(q, req, true);
      if (!g.upgraded) throw new Biz('upgrade_first', 409);     // only unique (upgraded) items are traded
      await q.run('UPDATE gifts SET list_price=? WHERE id=?', [price, g.id]);
      await q.run("INSERT INTO gift_events(gift_id,kind,from_user,price,created_at) VALUES(?, 'list', ?, ?, ?)", [g.id, req.user.id, price, now()]);
      return g.id;
    });
    res.json({ gift: await giftOut(id) });
  }));
  router.delete('/gifts/:id/list', route(async (req, res) => {
    const id = await db.tx(async (q) => {
      const g = await myGift(q, req, true);
      await q.run('UPDATE gifts SET list_price=NULL WHERE id=?', [g.id]);
      await q.run("INSERT INTO gift_events(gift_id,kind,from_user,created_at) VALUES(?, 'unlist', ?, ?)", [g.id, req.user.id, now()]);
      return g.id;
    });
    res.json({ gift: await giftOut(id) });
  }));

  // The buyer sends the price they saw. If the seller changed it in the meantime the purchase is refused (no bait and switch).
  router.post('/gifts/:id/market-buy', route(async (req, res) => {
    if (limited('mbuy:' + req.user.id, 30, 600000)) throw new Biz('rate_limited', 429);
    const gid = toId(req.params.id), expected = Number((req.body || {}).expected_price);
    if (!gid) throw new Biz('not_found', 404);
    let sellerId;
    await db.tx(async (q) => {
      const g = await q.get('SELECT * FROM gifts WHERE id=? FOR UPDATE', [gid]);
      if (!g || g.list_price == null) throw new Biz('not_for_sale', 409);
      if (g.owner_id === req.user.id) throw new Biz('own_item', 400);
      if (g.list_price !== expected) throw new Biz('price_changed', 409);
      sellerId = g.owner_id;
      const fee = Math.floor(g.list_price * MARKET_FEE_PERCENT() / 100);
      // balances are changed in user-id order so two people trading with each other can never deadlock
      const ops = [[req.user.id, -g.list_price, 'market_buy'], [sellerId, g.list_price - fee, 'market_sale']].sort((a, b) => a[0] - b[0]);
      for (const [uid, delta, reason] of ops) await addCoins(q, uid, delta, reason, 'gift#' + g.id);
      await q.run('UPDATE gifts SET owner_id=?, list_price=NULL, show_in_profile=TRUE WHERE id=?', [req.user.id, g.id]);
      await q.run("INSERT INTO gift_events(gift_id,kind,from_user,to_user,price,created_at) VALUES(?, 'sale', ?, ?, ?, ?)", [g.id, sellerId, req.user.id, g.list_price, now()]);
    });
    const buyer = await getUser(req.user.id), seller = await getUser(sellerId);
    pushWallet(buyer.id, buyer.coins); pushWallet(seller.id, seller.coins);
    sendTo(seller.id, { t: 'gift_sold', gift_id: gid, buyer: miniUser(buyer) });
    fire(buyer.id, 'gift_changed');
    res.json({ gift: await giftOut(gid, true), coins: buyer.coins });
  }));

  /* ------------------------------------------------------------ OWNER: catalogue management */
  const intIn = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
  router.post('/gift-types', need('gifts.manage'), route(async (req, res) => {
    const b = req.body || {};
    const slug = String(b.slug || '').toLowerCase();
    const name = String(b.name || '').trim().slice(0, 40);
    const price = intIn(b.price, 1, MAX_PRICE), up = intIn(b.upgrade_price, 1, MAX_PRICE), hue = intIn(b.hue == null ? 130 : b.hue, 0, 360);
    const supply = b.supply == null || b.supply === '' ? null : intIn(b.supply, 1, 10000000);
    if (!/^[a-z0-9_]{2,24}$/.test(slug) || !name || !price || !up || hue == null || !SHAPES.includes(b.shape) || (b.rarity != null && !RARITIES.includes(b.rarity)) || (b.supply != null && b.supply !== '' && supply == null)) throw new Biz('bad_request', 400);
    let t;
    try { t = await db.get('INSERT INTO gift_types(slug,name,descr,shape,hue,price,upgrade_price,supply,rarity,created_at) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *', [slug, name, String(b.descr || '').slice(0, 140), b.shape, hue, price, up, supply, b.rarity || 'common', now()]); }
    catch (e) { if (e.code === '23505') throw new Biz('slug_taken', 409); throw e; }
    await audit(req, 'gifts.type_create', { target: slug, details: 'price ' + price });
    res.json({ type: typeOut(t) });
  }));
  router.patch('/gift-types/:id', need('gifts.manage'), route(async (req, res) => {
    const id = toId(req.params.id), b = req.body || {};
    const t = id && await db.get('SELECT * FROM gift_types WHERE id=?', [id]);
    if (!t) throw new Biz('not_found', 404);
    const price = b.price == null ? t.price : intIn(b.price, 1, MAX_PRICE);
    const up = b.upgrade_price == null ? t.upgrade_price : intIn(b.upgrade_price, 1, MAX_PRICE);
    let supply = t.supply;
    if (b.supply !== undefined) { supply = b.supply === null || b.supply === '' ? null : intIn(b.supply, 1, 10000000); if (b.supply !== null && b.supply !== '' && (supply == null || supply < t.minted)) throw new Biz('bad_supply', 400); }
    const active = b.active == null ? t.active : !!b.active;
    if (!price || !up) throw new Biz('bad_request', 400);
    const rarity = b.rarity == null ? t.rarity : b.rarity;
    if (!RARITIES.includes(rarity)) throw new Biz('bad_request', 400);
    const n = await db.get('UPDATE gift_types SET price=?, upgrade_price=?, supply=?, active=?, rarity=? WHERE id=? RETURNING *', [price, up, supply, active, rarity, id]);
    await audit(req, 'gifts.type_update', { target: t.slug, details: `price ${t.price}->${price}, upgrade ${t.upgrade_price}->${up}, supply ${t.supply}->${supply}, active ${t.active}->${active}` });
    res.json({ type: typeOut(n) });
  }));
};
