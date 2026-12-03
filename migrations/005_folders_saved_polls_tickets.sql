-- 0.5.0 stage 1: chat folders, per-chat preferences (notifications, favourite, wallpaper),
-- saved items, scheduled messages, polls, support tickets.

/* ------------------------------------------------ per-user, per-chat preferences */
CREATE TABLE chat_prefs (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  muted_until BIGINT NOT NULL DEFAULT 0,            -- 0 = not muted, 9007199254740991 = forever
  mentions_only BOOLEAN NOT NULL DEFAULT FALSE,
  favorite BOOLEAN NOT NULL DEFAULT FALSE,
  wallpaper TEXT NOT NULL DEFAULT '',               -- '' | 'preset:<id>' | 'file:<files.id>'
  PRIMARY KEY (user_id, chat_id)
);

/* ------------------------------------------------------------------- folders */
CREATE TABLE chat_folders (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '📁',
  position INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_folders_user ON chat_folders(user_id, position);
CREATE TABLE folder_chats (
  folder_id BIGINT NOT NULL REFERENCES chat_folders(id) ON DELETE CASCADE,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  PRIMARY KEY (folder_id, chat_id)
);

/* ---------------------------------------------------------------- saved items */
CREATE TABLE saved_items (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                               -- text | image | video | voice | audio | file | link | note
  text TEXT NOT NULL DEFAULT '',
  file_id TEXT REFERENCES files(id) ON DELETE SET NULL,   -- own copy of the file, survives deletion of the original
  from_name TEXT NOT NULL DEFAULT '',
  chat_title TEXT NOT NULL DEFAULT '',
  src_message_id BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_saved_user ON saved_items(user_id, id DESC);
CREATE UNIQUE INDEX saved_once ON saved_items(user_id, src_message_id) WHERE src_message_id IS NOT NULL;

/* --------------------------------------------------------- scheduled messages */
CREATE TABLE scheduled_messages (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  text TEXT NOT NULL DEFAULT '',
  file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
  kind TEXT,
  reply_to BIGINT,
  send_at BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','cancelled')),
  error TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_sched_due ON scheduled_messages(send_at) WHERE status = 'pending';
CREATE INDEX idx_sched_user ON scheduled_messages(user_id, status);

/* ------------------------------------------------------------------------ polls */
CREATE TABLE polls (
  id BIGSERIAL PRIMARY KEY,
  message_id BIGINT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  multiple BOOLEAN NOT NULL DEFAULT FALSE,
  anonymous BOOLEAN NOT NULL DEFAULT TRUE,
  closed BOOLEAN NOT NULL DEFAULT FALSE,
  closes_at BIGINT,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE poll_options (
  id BIGSERIAL PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX idx_poll_opts ON poll_options(poll_id, pos);
CREATE TABLE poll_votes (
  poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  option_id BIGINT NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (option_id, user_id)
);
CREATE INDEX idx_poll_votes_user ON poll_votes(poll_id, user_id);

/* ------------------------------------------------------------ support tickets */
CREATE TABLE tickets (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
  assigned_to BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX idx_tickets_user ON tickets(user_id, id DESC);
CREATE INDEX idx_tickets_status ON tickets(status, updated_at DESC);
CREATE TABLE ticket_messages (
  id BIGSERIAL PRIMARY KEY,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  is_staff BOOLEAN NOT NULL DEFAULT FALSE,
  text TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_ticket_msgs ON ticket_messages(ticket_id, id);
