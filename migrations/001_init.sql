-- DARK MESSENGER: initial PostgreSQL schema.
-- All ids are BIGINT, all timestamps are milliseconds since epoch (BIGINT).

CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  status_text TEXT NOT NULL DEFAULT '',
  avatar_file TEXT,
  pass_hash TEXT NOT NULL,
  pass_salt TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  recovery_salt TEXT NOT NULL,
  rank TEXT NOT NULL DEFAULT 'USER'
    CHECK (rank IN ('OWNER','OWNER2','ADMIN','MODERATOR','DARK_CLIENT','VIP','USER')),
  owner2_perms TEXT NOT NULL DEFAULT '[]',
  banned INTEGER NOT NULL DEFAULT 0,
  ban_reason TEXT NOT NULL DEFAULT '',
  priv_last_seen TEXT NOT NULL DEFAULT 'all',
  priv_read_receipts INTEGER NOT NULL DEFAULT 1,
  priv_who_can_message TEXT NOT NULL DEFAULT 'all',
  notif_enabled INTEGER NOT NULL DEFAULT 1,
  accent TEXT NOT NULL DEFAULT 'green',
  created_at BIGINT NOT NULL,
  last_seen BIGINT NOT NULL
);
-- Usernames are unique ignoring case.
CREATE UNIQUE INDEX users_username_lower ON users (lower(username));
-- The database itself refuses a second OWNER, even if application code is bypassed.
CREATE UNIQUE INDEX users_single_owner ON users (rank) WHERE rank = 'OWNER';

-- One row per signed-in device. Tokens are random and stored only as SHA-256 hashes.
-- access_*  : short-lived token sent with every request.
-- refresh_* : long-lived, single-use token that is rotated on every refresh.
CREATE TABLE sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  last_used BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  support_by BIGINT REFERENCES users(id),
  access_hash TEXT NOT NULL UNIQUE,
  access_expires_at BIGINT NOT NULL,
  refresh_hash TEXT NOT NULL UNIQUE,
  prev_refresh_hash TEXT,
  rotated_at BIGINT
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_prev_refresh ON sessions(prev_refresh_hash) WHERE prev_refresh_hash IS NOT NULL;

-- One-time tickets for opening the WebSocket (so tokens never go into URLs).
CREATE TABLE ws_tickets (
  hash TEXT PRIMARY KEY,
  session_id BIGINT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);

CREATE TABLE chats (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('dm','group','channel')),
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  handle TEXT UNIQUE,
  owner_id BIGINT REFERENCES users(id),
  dm_key TEXT UNIQUE,
  pinned_id BIGINT,
  created_at BIGINT NOT NULL
);

CREATE TABLE members (
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  joined_at BIGINT NOT NULL,
  last_read_id BIGINT NOT NULL DEFAULT 0,
  last_delivered_id BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX members_user ON members(user_id);

-- Files live in the database: the disk of a free Render service is wiped on every restart.
CREATE TABLE files (
  id TEXT PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  data BYTEA NOT NULL
);

CREATE TABLE messages (
  id BIGSERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_id BIGINT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'text',
  file_id TEXT REFERENCES files(id),
  reply_to BIGINT,
  forward_from TEXT,
  created_at BIGINT NOT NULL,
  edited_at BIGINT,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_msg_chat ON messages(chat_id, id);
CREATE INDEX idx_msg_file ON messages(file_id) WHERE file_id IS NOT NULL;
CREATE INDEX idx_msg_created ON messages(created_at);

CREATE TABLE reactions (
  message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE contacts (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, contact_id)
);
CREATE INDEX contacts_contact ON contacts(contact_id);

CREATE TABLE blocks (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, blocked_id)
);

CREATE TABLE reports (
  id BIGSERIAL PRIMARY KEY,
  reporter_id BIGINT NOT NULL REFERENCES users(id),
  message_id BIGINT,
  target_user_id BIGINT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at BIGINT NOT NULL
);
CREATE INDEX reports_status ON reports(status);

CREATE TABLE bug_reports (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at BIGINT NOT NULL
);

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT,
  actor_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_user_id BIGINT,
  target TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_audit_target ON audit_logs(target_user_id);
CREATE INDEX idx_audit_created ON audit_logs(created_at);

CREATE TABLE auth_events (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ip TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX auth_events_created ON auth_events(created_at);

CREATE TABLE error_logs (
  id BIGSERIAL PRIMARY KEY,
  message TEXT NOT NULL,
  route TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX error_logs_created ON error_logs(created_at);

CREATE TABLE support_grants (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE updates (
  id BIGSERIAL PRIMARY KEY,
  version TEXT NOT NULL,
  notes TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

INSERT INTO settings(key, value) VALUES
  ('registration_open', '1'),
  ('announcement', ''),
  ('min_version', '0.1.0'),
  ('max_file_mb', '10')
ON CONFLICT (key) DO NOTHING;
