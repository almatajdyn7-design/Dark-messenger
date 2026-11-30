-- 0.3.0: device tokens for push notifications (Firebase Cloud Messaging) when the app is closed.
CREATE TABLE push_tokens (
  token TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id BIGINT REFERENCES sessions(id) ON DELETE CASCADE,
  platform TEXT NOT NULL DEFAULT 'android',
  created_at BIGINT NOT NULL,
  last_ok_at BIGINT
);
CREATE INDEX idx_push_user ON push_tokens(user_id);
