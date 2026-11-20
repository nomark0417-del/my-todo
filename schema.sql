CREATE TABLE IF NOT EXISTS todo_users (
  username TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  pw_salt TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS todo_sessions (
  token TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS todo_sync (
  pin TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS todo_telegram (
  chat_id TEXT PRIMARY KEY,
  bot_token TEXT NOT NULL,
  sync_pin TEXT NOT NULL,
  webhook_secret TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
