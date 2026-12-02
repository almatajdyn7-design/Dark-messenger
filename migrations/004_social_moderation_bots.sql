-- 0.4.0: streaks, levels, achievements, missions, themes, rich status, DARK ID,
-- secret chats with disappearing messages, group moderation, bots.

/* ---------------------------------------------------------------- users */
CREATE SEQUENCE dark_id_seq START 1000001;
ALTER TABLE users ADD COLUMN dark_id BIGINT NOT NULL DEFAULT nextval('dark_id_seq');
CREATE UNIQUE INDEX users_dark_id ON users(dark_id);

ALTER TABLE users ADD COLUMN streak INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN best_streak INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0);
ALTER TABLE users ADD COLUMN msg_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'dark_green';
ALTER TABLE users ADD COLUMN status_emoji TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN status_color TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN status_file TEXT REFERENCES files(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN status_until BIGINT;
ALTER TABLE users ADD COLUMN is_bot BOOLEAN NOT NULL DEFAULT FALSE;

-- A streak that was already running when this update arrived keeps counting from one.
UPDATE users SET streak = 1, best_streak = 1 WHERE last_daily_day >= 0;

/* -------------------------------------------------- themes, achievements, missions */
CREATE TABLE user_themes (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  theme_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, theme_id)
);

CREATE TABLE achievements_unlocked (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, code)
);

-- Per-day counters. Missions read them; `claimed` stops a reward being paid twice.
-- day = -1 is used for one-time missions.
CREATE TABLE daily_counters (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day INTEGER NOT NULL,
  key TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  claimed BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (user_id, day, key)
);

/* ----------------------------------------------------------------- gifts */
ALTER TABLE gift_types ADD COLUMN rarity TEXT NOT NULL DEFAULT 'common' CHECK (rarity IN ('common','rare','epic','legendary'));
UPDATE gift_types SET rarity = 'common'    WHERE slug IN ('spark', 'screen');
UPDATE gift_types SET rarity = 'rare'      WHERE slug IN ('chip', 'shield');
UPDATE gift_types SET rarity = 'epic'      WHERE slug = 'core';
UPDATE gift_types SET rarity = 'legendary' WHERE slug = 'crown';

/* ----------------------------------------------- secret chats, disappearing messages */
ALTER TABLE chats ADD COLUMN secret BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE chats ADD COLUMN ttl_seconds INTEGER CHECK (ttl_seconds IS NULL OR ttl_seconds BETWEEN 5 AND 2592000);
ALTER TABLE messages ADD COLUMN expires_at BIGINT;
CREATE INDEX idx_msg_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;

/* ------------------------------------------------------------ moderation */
ALTER TABLE members DROP CONSTRAINT members_role_check;
ALTER TABLE members ADD CONSTRAINT members_role_check CHECK (role IN ('owner','admin','moderator','member'));

CREATE TABLE chat_bans (
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_user BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  until BIGINT,                          -- NULL = forever
  created_at BIGINT NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE chat_mutes (
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_user BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  until BIGINT,                          -- NULL = until an admin removes it
  created_at BIGINT NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE chat_warns (
  id BIGSERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_user BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_warns ON chat_warns(chat_id, user_id);
CREATE TABLE mod_log (
  id BIGSERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  target_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_modlog ON mod_log(chat_id, id DESC);

/* ------------------------------------------------------------------ bots */
CREATE TABLE bots (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  commands JSONB NOT NULL DEFAULT '[]',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_bots_owner ON bots(owner_id);
CREATE TABLE bot_updates (
  id BIGSERIAL PRIMARY KEY,
  bot_id BIGINT NOT NULL REFERENCES bots(user_id) ON DELETE CASCADE,
  payload JSONB NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_bot_updates ON bot_updates(bot_id, id);

/* --------------------------------------------------- reports with a category and details */
ALTER TABLE reports ADD COLUMN category TEXT NOT NULL DEFAULT 'other';
ALTER TABLE reports ADD COLUMN details TEXT NOT NULL DEFAULT '';
ALTER TABLE reports ADD COLUMN chat_id BIGINT REFERENCES chats(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN target_chat_id BIGINT REFERENCES chats(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN snapshot TEXT NOT NULL DEFAULT '';        -- the reported text, kept even if the message is deleted later
ALTER TABLE reports ADD COLUMN resolved_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN resolved_at BIGINT;
ALTER TABLE reports ADD COLUMN resolution TEXT NOT NULL DEFAULT '';
CREATE INDEX reports_chat ON reports(chat_id, status);

/* ------------------------------------------------------------ slow mode */
ALTER TABLE chats ADD COLUMN slow_seconds INTEGER CHECK (slow_seconds IS NULL OR slow_seconds BETWEEN 5 AND 86400);
