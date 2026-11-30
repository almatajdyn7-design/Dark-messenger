-- 0.3.0: DARK coins (free in-app currency), gifts / collectible items, voice and video calls.
-- DARK coins have no cash value and cannot be bought with money.

ALTER TABLE users ADD COLUMN coins INTEGER NOT NULL DEFAULT 0 CHECK (coins >= 0);
ALTER TABLE users ADD COLUMN last_daily_day INTEGER NOT NULL DEFAULT -1;

-- Every change of a balance is written here in the same transaction, so the balance can always be re-computed.
CREATE TABLE coin_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  reason TEXT NOT NULL,              -- welcome | daily | gift_buy | gift_upgrade | market_buy | market_sale | ...
  ref TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_ledger_user ON coin_ledger(user_id, id DESC);

-- Accounts that already exist get the welcome bonus once.
UPDATE users SET coins = 10;
INSERT INTO coin_ledger(user_id, delta, balance_after, reason, created_at)
  SELECT id, 10, 10, 'welcome', (extract(epoch from now()) * 1000)::bigint FROM users;

CREATE TABLE gift_types (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  descr TEXT NOT NULL DEFAULT '',
  shape TEXT NOT NULL,               -- which drawing the client uses (core, screen, shield, ...)
  hue INTEGER NOT NULL DEFAULT 130,  -- base colour of the drawing (HSL hue)
  price INTEGER NOT NULL CHECK (price >= 1),
  upgrade_price INTEGER NOT NULL CHECK (upgrade_price >= 1),
  supply INTEGER CHECK (supply IS NULL OR supply >= 1),   -- NULL = unlimited
  minted INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at BIGINT NOT NULL,
  CHECK (supply IS NULL OR minted <= supply)
);

CREATE TABLE gifts (
  id BIGSERIAL PRIMARY KEY,
  type_id BIGINT NOT NULL REFERENCES gift_types(id),
  serial_no INTEGER NOT NULL,
  owner_id BIGINT NOT NULL REFERENCES users(id),
  from_user_id BIGINT REFERENCES users(id),
  note TEXT NOT NULL DEFAULT '',
  upgraded BOOLEAN NOT NULL DEFAULT FALSE,
  attrs JSONB,                       -- model, backdrop, symbol, rarity: rolled by the server when upgraded
  list_price INTEGER CHECK (list_price IS NULL OR list_price >= 1),
  show_in_profile BOOLEAN NOT NULL DEFAULT TRUE,
  created_at BIGINT NOT NULL,
  upgraded_at BIGINT,
  UNIQUE (type_id, serial_no)
);
CREATE INDEX idx_gifts_owner ON gifts(owner_id);
CREATE INDEX idx_gifts_market ON gifts(type_id, list_price) WHERE list_price IS NOT NULL;

CREATE TABLE gift_events (
  id BIGSERIAL PRIMARY KEY,
  gift_id BIGINT NOT NULL REFERENCES gifts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                -- mint | send | upgrade | list | unlist | sale
  from_user BIGINT,
  to_user BIGINT,
  price INTEGER,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_gift_events ON gift_events(gift_id, id);

ALTER TABLE messages ADD COLUMN gift_id BIGINT REFERENCES gifts(id);

CREATE TABLE calls (
  id BIGSERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  caller_id BIGINT NOT NULL REFERENCES users(id),
  callee_id BIGINT NOT NULL REFERENCES users(id),
  video BOOLEAN NOT NULL DEFAULT FALSE,
  state TEXT NOT NULL DEFAULT 'ringing',   -- ringing | active | ended
  end_reason TEXT,                          -- completed | missed | declined | cancelled | busy | failed
  created_at BIGINT NOT NULL,
  answered_at BIGINT,
  ended_at BIGINT
);
CREATE INDEX idx_calls_chat ON calls(chat_id, id DESC);

-- Starting catalogue. Prices are in DARK coins and can be changed by the OWNER in the panel.
INSERT INTO gift_types(slug, name, descr, shape, hue, price, upgrade_price, supply, created_at) VALUES
 ('spark',    'Искра',        'Маленький заряд. Для начала.',                    'bolt',   130, 3,  5,  NULL, (extract(epoch from now()) * 1000)::bigint),
 ('screen',   'Экран',        'Дрон-экран с бегущим кодом.',                     'screen', 140, 5,  8,  NULL, (extract(epoch from now()) * 1000)::bigint),
 ('chip',     'Чип',          'Процессор с зелёным свечением.',                  'chip',   120, 8,  12, 5000, (extract(epoch from now()) * 1000)::bigint),
 ('shield',   'Щит',          'Защитное поле DARK.',                             'shield', 150, 12, 15, 2000, (extract(epoch from now()) * 1000)::bigint),
 ('core',     'Ядро 3.0',     'Ядро ИИ. Редкий подарок.',                        'core',   135, 20, 25, 1000, (extract(epoch from now()) * 1000)::bigint),
 ('crown',    'Корона Пустоты','Лимитированная серия.',                           'crown',  110, 40, 40, 300,  (extract(epoch from now()) * 1000)::bigint);
