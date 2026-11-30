'use strict';
// DARK coins, gift shop, collection, market. All prices, balances and ownership are decided by the server;
// this file only shows them and sends the user's choices.
(function () {
  const DM = window.DM, h = DM.h;
  DM.addIcons({
    gift: '<rect x="3.5" y="8.5" width="17" height="12" rx="1.5"/><path d="M12 8.5v12M3 12.5h18M12 8.5C9 8.5 7 7 7 5.5S9 3 10.5 4.5 12 8.5 12 8.5zm0 0c3 0 5-1.5 5-3S15 3 13.5 4.5 12 8.5 12 8.5z"/>',
    coin: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v9M9.2 10c.6-1 1.6-1.4 2.8-1.4 1.6 0 2.8.8 2.8 2s-1.2 1.7-2.8 2-2.8.8-2.8 2 1.2 2 2.8 2c1.2 0 2.3-.5 2.9-1.5"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    video: '<rect x="3" y="6.5" width="12.5" height="11" rx="2.5"/><path d="M15.5 10.5 21 7.5v9l-5.5-3z"/>',
    mute: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18"/>',
    camoff: '<rect x="3" y="6.5" width="12.5" height="11" rx="2.5"/><path d="M15.5 10.5 21 7.5v9l-5.5-3zM3 3l18 18"/>',
    hang: '<path d="M3 14.5c5-5 13-5 18 0l-1.5 3-4-1.5v-2.5a10 10 0 0 0-7 0V16l-4 1.5z"/>'
  });
  const coinIcon = () => { const i = DM.icon('coin'); i.setAttribute('class', 'coin'); return i; };
  const price = (n) => h('span', { class: 'price' }, coinIcon(), String(n));
  const TIER = { common: 'Обычный', rare: 'Редкий', epic: 'Эпический', legendary: 'Легендарный' };
  const W = DM.wsHandlers;

  /* ---------------- wallet state ---------------- */
  DM.wallet = null;
  DM.loadWallet = async function (welcome) {
    try {
      DM.wallet = await DM.get('/wallet');
      if (welcome && DM.wallet.ledger.length === 1 && DM.wallet.ledger[0].reason === 'welcome') DM.toast('Добро пожаловать! На счёте ' + DM.wallet.coins + ' DARK монет');
      DM.updateWalletDot();
      if (DM.tab === 'gifts' && DM.onWallet) DM.onWallet();
    } catch (e) { /* offline: the tab loads it again when opened */ }
  };
  DM.updateWalletDot = function () {
    const b = document.querySelector('nav.tabs [data-tab="gifts"]'); if (!b) return;
    const old = b.querySelector('.dot'); if (old) old.remove();
    if (DM.wallet && DM.wallet.daily && DM.wallet.daily.can_claim) b.appendChild(h('span', { class: 'dot' }, '+1'));
  };
  W.wallet = (d) => { if (DM.wallet) DM.wallet.coins = d.coins; if (DM.onWallet) DM.onWallet(); };
  W.gift_sold = (d) => { DM.toast('Твой предмет куплен: @' + (d.buyer && d.buyer.username)); if (DM.tab === 'gifts' && DM.onWallet) DM.onWallet(true); };

  function untilText(ms) {
    const m = Math.max(1, Math.ceil((ms - Date.now()) / 60000));
    return m >= 60 ? Math.floor(m / 60) + ' ч ' + (m % 60) + ' мин' : m + ' мин';
  }
  const fail = (e) => DM.toast(DM.errText(e));
  // opens a sheet with a people search; calls onPick(user) when somebody is chosen
  DM.pickUser = function (title, onPick) {
    const sh = DM.sheet(title, DM.userPicker((u) => { sh.close(); onPick(u); }, [DM.me.id]));
    return sh;
  };
  function confirmSheet(title, text, okLabel, fn) {
    const err = h('div', { class: 'err' });
    const ok = h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
      ok.disabled = true;
      try { await fn(); sh.close(); } catch (e) { err.textContent = DM.errText(e); ok.disabled = false; }
    } }, okLabel);
    const sh = DM.sheet(title, h('div', { class: 'stack' }, h('p', { class: 'note', style: 'font-size:14px;color:var(--fg)' }, text), err, ok,
      h('button', { class: 'btn block', type: 'button', onclick: () => sh.close() }, 'Отмена')));
    return sh;
  }

  /* ---------------- gift pieces ---------------- */
  DM.giftCard = function (g, msg) {
    const mine = msg && DM.me && msg.sender.id === DM.me.id;
    return h('button', { class: 'giftcard', type: 'button', onclick: (e) => { e.stopPropagation(); DM.giftSheet(g.id); } },
      DM.giftArt(g.type, g.attrs, 110),
      h('div', { class: 'meta' }, h('b', null, g.type.name + ' #' + g.serial_no), h('small', null, g.upgraded ? 'Уникальный · ' + TIER[g.attrs.tier] : (mine ? 'Ты подарил' : 'Тебе подарили')), h('small', { class: 'open' }, 'Открыть')));
  };

  function tile(g, opts) {
    opts = opts || {};
    return h('button', { class: 'gcard', type: 'button', onclick: opts.onclick },
      DM.giftArt(g.type || g, g.attrs || null, 92),
      h('b', null, (g.type ? g.type.name : g.name) + (g.serial_no ? ' #' + g.serial_no : '')),
      opts.price != null ? price(opts.price) : null,
      opts.sub ? h('small', null, opts.sub) : null);
  }

  /* ---------------- item sheet ---------------- */
  DM.giftSheet = async function (id, after) {
    let g;
    try { g = (await DM.get('/gifts/' + id)).gift; } catch (e) { return fail(e); }
    const mine = g.owner && g.owner.id === DM.me.id;
    const box = h('div', { class: 'stack' });
    const sh = DM.sheet(null, box);
    const done = async (msg) => { if (msg) DM.toast(msg); await DM.loadWallet(); sh.close(); if (after) after(); else if (DM.tab === 'gifts' && DM.onWallet) DM.onWallet(true); };
    const rows = [];
    const row = (k, v) => rows.push(h('div', { class: 'kv' }, h('span', null, k), h('b', null, v)));
    row('Тираж', g.type.supply == null ? 'без лимита' : g.type.minted + ' из ' + g.type.supply + ' выпущено');
    if (g.upgraded) {
      const a = g.attrs;
      row('Модель', a.model.name + ' · ' + (a.model.per_mille / 10) + '%'); row('Фон', a.backdrop.name + ' · ' + (a.backdrop.per_mille / 10) + '%'); row('Символ', a.symbol.name + ' · ' + (a.symbol.per_mille / 10) + '%');
      row('Редкость', TIER[a.tier] + ' (шанс комбинации ' + a.chance_percent + '%)');
    } else row('Статус', 'Обычный подарок. Улучши, чтобы получить уникальные свойства.');
    row('Владелец', g.owner ? g.owner.display_name + ' (@' + g.owner.username + ')' : '—');
    if (g.from) row('Подарил', g.from.display_name);
    box.appendChild(h('div', { style: 'text-align:center' }, DM.giftArt(g.type, g.attrs, 150), h('h2', { style: 'margin:6px 0 0' }, g.type.name + ' #' + g.serial_no), g.note ? h('div', { class: 'note' }, '«' + g.note + '»') : null));
    box.appendChild(h('div', { class: 'group' }, rows));

    if (g.list_price != null) box.appendChild(h('div', { class: 'pill', style: 'align-self:center' }, 'Продаётся за ' + g.list_price));
    if (mine) {
      if (g.list_price != null) box.appendChild(h('button', { class: 'btn block', type: 'button', onclick: async () => { try { await DM.del('/gifts/' + g.id + '/list'); done('Снято с продажи'); } catch (e) { fail(e); } } }, 'Снять с продажи'));
      else {
        if (!g.upgraded) box.appendChild(h('button', { class: 'btn solid block', type: 'button', onclick: () => confirmSheet('Улучшить подарок', 'Сервер случайно выберет модель, фон и символ. Результат нельзя изменить. Стоимость: ' + g.type.upgrade_price + ' DARK монет.', 'Улучшить за ' + g.type.upgrade_price, async () => {
          const r = await DM.post('/gifts/' + g.id + '/upgrade'); sh.close(); await DM.loadWallet(); DM.toast('Выпало: ' + r.gift.attrs.model.name + ' · ' + TIER[r.gift.attrs.tier]); DM.giftSheet(g.id, after); if (DM.tab === 'gifts' && DM.onWallet) DM.onWallet(true);
        }) }, '✨ Улучшить за ' + g.type.upgrade_price));
        box.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => { sh.close(); DM.pickUser('Кому подарить?', (u) => {
          DM.askText('Подарить: ' + u.display_name, 'Подпись к подарку', 'Отправить', async (note) => { await DM.post('/gifts/' + g.id + '/transfer', { to_user_id: u.id, note }); DM.toast('Подарок отправлен'); if (DM.tab === 'gifts' && DM.onWallet) DM.onWallet(true); });
        }); } }, '🎁 Подарить другу'));
        if (g.upgraded) box.appendChild(h('button', { class: 'btn block', type: 'button', onclick: () => { sh.close(); DM.askText('Выставить на рынок', 'Цена в DARK монетах (целое число)', 'Продать', async (v) => {
          const n = Number(v); if (!Number.isInteger(n) || n < 1) throw Object.assign(new Error('Введи целое число от 1'), { code: 'x' });
          await DM.post('/gifts/' + g.id + '/list', { price: n }); DM.toast('Выставлено на рынок'); if (DM.tab === 'gifts' && DM.onWallet) DM.onWallet(true);
        }); } }, 'Продать на рынке'));
      }
      box.appendChild(h('button', { class: 'btn block', type: 'button', onclick: async () => { try { await DM.patch('/gifts/' + g.id, { show_in_profile: !g.show_in_profile }); done(g.show_in_profile ? 'Скрыто из профиля' : 'Показывается в профиле'); } catch (e) { fail(e); } } }, g.show_in_profile ? 'Скрыть из профиля' : 'Показывать в профиле'));
    } else if (g.list_price != null) {
      const fee = (DM.giftFee || 5);
      box.appendChild(h('button', { class: 'btn solid block', type: 'button', onclick: () => confirmSheet('Купить предмет', g.type.name + ' #' + g.serial_no + ' за ' + g.list_price + ' DARK монет. У тебя ' + (DM.wallet ? DM.wallet.coins : '?') + '. Продавец получит на ' + fee + '% меньше (комиссия сервиса).', 'Купить за ' + g.list_price, async () => {
        await DM.post('/gifts/' + g.id + '/market-buy', { expected_price: g.list_price }); sh.close(); await DM.loadWallet(); DM.toast('Предмет теперь твой'); if (DM.tab === 'gifts' && DM.onWallet) DM.onWallet(true);
      }) }, 'Купить за ' + g.list_price));
    }
    if (g.history && g.history.length) {
      const KIND = { mint: 'Создан', send: 'Передан', upgrade: 'Улучшен', list: 'Выставлен на рынок', unlist: 'Снят с продажи', sale: 'Продан' };
      box.appendChild(h('div', { class: 'sec' }, 'История'));
      box.appendChild(h('div', null, g.history.slice().reverse().map((e) => h('div', { class: 'logline' }, h('em', null, KIND[e.kind] || e.kind), ' ' + DM.fmtDate(e.created_at) + ' ' + DM.fmtTime(e.created_at) + (e.from ? ' · от @' + e.from.username : '') + (e.to ? ' → @' + e.to.username : '') + (e.price ? ' · ' + e.price : '')))));
    }
  };

  /* ---------------- sending a gift to somebody ---------------- */
  DM.giftFlow = async function (user) {
    let types; try { const r = await DM.get('/gifts/types'); types = r.types.filter((t) => t.active); } catch (e) { return fail(e); }
    if (!DM.wallet) await DM.loadWallet();
    const grid = h('div', { class: 'ggrid' }, types.map((t) => tile(t, { price: t.price, sub: t.left == null ? null : 'осталось ' + t.left, onclick: () => {
      if (t.left === 0) return DM.toast('Тираж закончился');
      sh.close();
      const note = h('input', { type: 'text', maxlength: 140, placeholder: 'Подпись (необязательно)', 'aria-label': 'Подпись' });
      const body = h('div', { class: 'stack' }, h('div', { style: 'text-align:center' }, DM.giftArt(t, null, 120)), h('p', { class: 'note', style: 'text-align:center' }, t.descr), note);
      const csh = confirmSheet('Подарок для ' + user.display_name, 'Подарить «' + t.name + '» за ' + t.price + ' DARK монет. У тебя ' + (DM.wallet ? DM.wallet.coins : '?') + '.', 'Подарить за ' + t.price, async () => {
        await DM.post('/gifts/buy', { type_id: t.id, to_user_id: user.id, note: note.value });
        await DM.loadWallet(); DM.toast('Подарок отправлен');
      });
      csh.querySelector('.sheet').insertBefore(body, csh.querySelector('.sheet').children[1]);
    } })));
    const sh = DM.sheet('Подарок для ' + user.display_name, h('div', null, h('p', { class: 'note' }, 'На счёте: ' + (DM.wallet ? DM.wallet.coins : '?') + ' DARK монет'), grid));
  };

  DM.userCollection = async function (box, userId) {
    try {
      const r = await DM.get('/users/' + userId + '/gifts');
      if (!r.gifts.length) return;
      box.appendChild(h('div', { class: 'sec' }, 'Коллекция'));
      box.appendChild(h('div', { class: 'gmini' }, r.gifts.slice(0, 12).map((g) => h('button', { type: 'button', 'aria-label': g.type.name + ' #' + g.serial_no, onclick: () => DM.giftSheet(g.id) }, DM.giftArt(g.type, g.attrs, 56)))));
    } catch (e) { /* the collection is optional */ }
  };

  /* ---------------- the "Подарки" tab ---------------- */
  let state = { view: 'shop', typeFilter: null };
  let hostMain = null, body = null, head = null;
  DM.onWallet = (reload) => { if (hostMain && hostMain.isConnected) { drawHead(); if (reload) draw(); } };

  DM.renderGifts = function (main, title) {
    hostMain = main; title.textContent = 'Подарки';
    head = h('div'); body = h('div');
    main.appendChild(head);
    const seg = h('div', { class: 'segs', role: 'tablist' });
    [['shop', 'Магазин'], ['market', 'Рынок'], ['mine', 'Мои'], ['ledger', 'История']].forEach(([k, l]) => {
      const btn = h('button', { type: 'button', 'data-v': k, 'aria-pressed': String(state.view === k), onclick: () => { state.view = k; for (const x of seg.children) x.setAttribute('aria-pressed', String(x === btn)); draw(); } }, l);
      seg.appendChild(btn);
    });
    main.appendChild(seg); main.appendChild(body);
    drawHead(); draw();
    DM.loadWallet();
  };

  function drawHead() {
    if (!head) return; DM.clear(head);
    const w = DM.wallet;
    const claim = h('button', { class: 'btn solid', type: 'button', disabled: !(w && w.daily.can_claim) }, w && !w.daily.can_claim && w.daily.next_at ? 'Через ' + untilText(w.daily.next_at) : 'Забрать +1');
    claim.addEventListener('click', async () => {
      claim.disabled = true;
      try { const r = await DM.post('/wallet/daily'); DM.wallet.coins = r.coins; DM.wallet.daily = { amount: 1, can_claim: false, next_at: r.next_at }; DM.toast('+1 DARK монета. Заходи завтра!'); DM.updateWalletDot(); drawHead(); }
      catch (e) { fail(e); DM.loadWallet(); }
    });
    head.appendChild(h('div', { class: 'wallet' },
      h('div', null, h('small', null, 'DARK МОНЕТЫ'), h('div', { class: 'bal' }, coinIcon(), h('span', { 'aria-live': 'polite' }, w ? String(w.coins) : '…'))),
      claim));
    head.appendChild(h('p', { class: 'note' }, 'Монеты бесплатные: 10 при регистрации и +1 за каждый день, когда заходишь. За деньги их купить нельзя, и вывести их тоже нельзя.'));
  }

  async function draw() {
    if (!body) return; DM.clear(body);
    const view = state.view;
    try {
      if (view === 'shop') {
        const r = await DM.get('/gifts/types'); DM.giftFee = r.fee_percent;
        if (state.view !== view) return;
        body.appendChild(h('div', { class: 'ggrid' }, r.types.filter((t) => t.active).map((t) => tile(t, { price: t.price, sub: t.left == null ? 'без лимита' : (t.left === 0 ? 'тираж закончился' : 'осталось ' + t.left + ' из ' + t.supply), onclick: () => shopItem(t) }))));
      } else if (view === 'market') {
        const types = (await DM.get('/gifts/types')).types;
        const r = await DM.get('/gifts/market' + (state.typeFilter ? '?type_id=' + state.typeFilter : '')); DM.giftFee = r.fee_percent;
        if (state.view !== view) return;
        body.appendChild(h('div', { class: 'chips', style: 'margin:4px 0 10px' }, [h('button', { class: 'chip', type: 'button', 'aria-pressed': String(!state.typeFilter), onclick: () => { state.typeFilter = null; draw(); } }, 'Все')].concat(types.filter((t) => t.active).map((t) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.typeFilter === t.id), onclick: () => { state.typeFilter = t.id; draw(); } }, t.name)))));
        body.appendChild(r.gifts.length ? h('div', { class: 'ggrid' }, r.gifts.map((g) => tile(g, { price: g.list_price, sub: g.attrs ? TIER[g.attrs.tier] : '', onclick: () => DM.giftSheet(g.id, draw) }))) : h('p', { class: 'note', style: 'text-align:center;padding:30px 0' }, 'На рынке пока пусто. Улучши подарок и выставь его на продажу.'));
      } else if (view === 'mine') {
        const r = await DM.get('/gifts/mine'); if (state.view !== view) return;
        body.appendChild(r.gifts.length ? h('div', { class: 'ggrid' }, r.gifts.map((g) => tile(g, { sub: g.list_price != null ? 'продаётся за ' + g.list_price : g.upgraded ? TIER[g.attrs.tier] : 'можно улучшить', onclick: () => DM.giftSheet(g.id, draw) }))) : h('p', { class: 'note', style: 'text-align:center;padding:30px 0' }, 'Здесь будут твои подарки. Купи первый в магазине.'));
      } else {
        const w = await DM.get('/wallet'); DM.wallet = w; drawHead(); if (state.view !== view) return;
        const R = { welcome: 'Бонус за регистрацию', daily: 'Ежедневный бонус', gift_buy: 'Покупка подарка', gift_upgrade: 'Улучшение подарка', market_buy: 'Покупка на рынке', market_sale: 'Продажа на рынке' };
        body.appendChild(h('div', { class: 'group' }, w.ledger.map((l) => h('div', { class: 'set' }, h('span', null, R[l.reason] || l.reason, h('small', null, DM.fmtDate(l.created_at) + ' ' + DM.fmtTime(l.created_at) + (l.ref && l.reason.startsWith('gift') ? ' · ' + l.ref : ''))), h('b', { style: 'color:' + (l.delta > 0 ? 'var(--accent)' : 'var(--fg)') }, (l.delta > 0 ? '+' : '') + l.delta)))));
      }
    } catch (e) { body.appendChild(h('p', { class: 'err' }, DM.errText(e))); }
  }

  function shopItem(t) {
    const box = h('div', { class: 'stack' });
    const sh = DM.sheet(null, box);
    box.appendChild(h('div', { style: 'text-align:center' }, DM.giftArt(t, null, 150), h('h2', { style: 'margin:6px 0 0' }, t.name), h('div', { class: 'note' }, t.descr)));
    box.appendChild(h('div', { class: 'group' },
      h('div', { class: 'kv' }, h('span', null, 'Цена'), h('b', null, t.price + ' DARK')), h('div', { class: 'kv' }, h('span', null, 'Улучшение до уникального'), h('b', null, t.upgrade_price + ' DARK')),
      h('div', { class: 'kv' }, h('span', null, 'Тираж'), h('b', null, t.supply == null ? 'без лимита' : t.minted + ' из ' + t.supply))));
    const soldOut = t.left === 0;
    box.appendChild(h('button', { class: 'btn solid block', type: 'button', disabled: soldOut, onclick: () => { sh.close(); confirmSheet('Купить себе', 'Купить «' + t.name + '» за ' + t.price + ' DARK монет? У тебя ' + (DM.wallet ? DM.wallet.coins : '?') + '.', 'Купить за ' + t.price, async () => {
      const r = await DM.post('/gifts/buy', { type_id: t.id }); await DM.loadWallet(); DM.toast('Куплено: ' + r.gift.type.name + ' #' + r.gift.serial_no); state.view = 'mine'; DM.route();
    }); } }, soldOut ? 'Тираж закончился' : 'Купить себе за ' + t.price));
    box.appendChild(h('button', { class: 'btn block', type: 'button', disabled: soldOut, onclick: () => { sh.close(); DM.pickUser('Кому подарить?', (u) => DM.giftFlowPick(u, t)); } }, '🎁 Подарить другу'));
  }
  // the gift is already chosen in the shop, so only the confirmation is needed
  DM.giftFlowPick = function (user, t) {
    const note = h('input', { type: 'text', maxlength: 140, placeholder: 'Подпись (необязательно)', 'aria-label': 'Подпись' });
    const csh = confirmSheet('Подарок для ' + user.display_name, 'Подарить «' + t.name + '» за ' + t.price + ' DARK монет. У тебя ' + (DM.wallet ? DM.wallet.coins : '?') + '.', 'Подарить за ' + t.price, async () => {
      await DM.post('/gifts/buy', { type_id: t.id, to_user_id: user.id, note: note.value }); await DM.loadWallet(); DM.toast('Подарок отправлен');
    });
    csh.querySelector('.sheet').insertBefore(h('div', { style: 'text-align:center' }, DM.giftArt(t, null, 110), note), csh.querySelector('.sheet').children[1]);
  };

  /* ---------------- OWNER: catalogue management ---------------- */
  DM.renderGiftAdmin = async function (b) {
    const r = await DM.get('/gifts/types');
    b.appendChild(h('p', { class: 'note' }, 'Цены в DARK монетах. Изменение цены не затрагивает уже купленные подарки. Тираж нельзя сделать меньше уже выпущенного.'));
    const list = h('div');
    const nums = (t) => {
      const p = h('input', { type: 'text', inputmode: 'numeric', value: t.price, 'aria-label': 'Цена', style: 'width:72px' }), u = h('input', { type: 'text', inputmode: 'numeric', value: t.upgrade_price, 'aria-label': 'Улучшение', style: 'width:72px' });
      const s = h('input', { type: 'text', inputmode: 'numeric', value: t.supply == null ? '' : t.supply, placeholder: '∞', 'aria-label': 'Тираж', style: 'width:72px' });
      return [p, u, s];
    };
    r.types.forEach((t) => {
      const [p, u, s] = nums(t);
      const act = h('input', { type: 'checkbox', checked: t.active, 'aria-label': 'Продаётся' });
      list.appendChild(h('div', { class: 'group', style: 'padding:10px 14px' }, h('div', { style: 'display:flex;gap:10px;align-items:center' }, DM.giftArt(t, null, 54), h('div', { class: 'meta' }, h('b', null, t.name), h('small', null, t.slug + ' · выпущено ' + t.minted))),
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px' }, h('label', { class: 'note' }, 'Цена ', p), h('label', { class: 'note' }, 'Улучшение ', u), h('label', { class: 'note' }, 'Тираж ', s), h('label', { class: 'note' }, act, ' в продаже'),
          h('button', { class: 'btn small', type: 'button', onclick: async () => {
            try { await DM.patch('/gift-types/' + t.id, { price: Number(p.value), upgrade_price: Number(u.value), supply: s.value.trim() === '' ? null : Number(s.value), active: act.checked }); DM.toast('Сохранено'); } catch (e) { fail(e); }
          } }, 'Сохранить'))));
    });
    b.appendChild(list);
    const f = { slug: h('input', { type: 'text', placeholder: 'код: a-z, 0-9, _', 'aria-label': 'Код' }), name: h('input', { type: 'text', placeholder: 'Название', 'aria-label': 'Название' }), descr: h('input', { type: 'text', placeholder: 'Описание', 'aria-label': 'Описание' }),
      shape: h('select', { 'aria-label': 'Форма' }, ['bolt', 'screen', 'chip', 'shield', 'core', 'crown', 'orb', 'cube'].map((x) => h('option', { value: x }, x))), hue: h('input', { type: 'text', inputmode: 'numeric', value: '130', 'aria-label': 'Оттенок 0-360' }),
      price: h('input', { type: 'text', inputmode: 'numeric', placeholder: 'Цена', 'aria-label': 'Цена' }), up: h('input', { type: 'text', inputmode: 'numeric', placeholder: 'Цена улучшения', 'aria-label': 'Цена улучшения' }), supply: h('input', { type: 'text', inputmode: 'numeric', placeholder: 'Тираж (пусто = без лимита)', 'aria-label': 'Тираж' }) };
    b.appendChild(h('div', { class: 'sec' }, 'Новый подарок'));
    b.appendChild(h('div', { class: 'group' }, h('div', { class: 'stack', style: 'padding:12px 0' }, f.slug, f.name, f.descr, h('div', { style: 'display:flex;gap:8px' }, f.shape, f.hue), f.price, f.up, f.supply,
      h('button', { class: 'btn solid block', type: 'button', onclick: async () => {
        try { await DM.post('/gift-types', { slug: f.slug.value.trim(), name: f.name.value, descr: f.descr.value, shape: f.shape.value, hue: Number(f.hue.value), price: Number(f.price.value), upgrade_price: Number(f.up.value), supply: f.supply.value.trim() === '' ? null : Number(f.supply.value) }); DM.toast('Подарок добавлен'); DM.route(); } catch (e) { fail(e); }
      } }, 'Добавить'))));
  };
})();
