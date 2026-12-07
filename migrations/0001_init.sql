-- Lumen on Cloudflare D1. Apply with: wrangler d1 execute lumen --remote --file=migrations/0001_init.sql
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  pw_hash TEXT,
  pw_salt TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,          -- link-magic | link-recovery | code
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS login_tokens_user ON login_tokens(user_id);
CREATE TABLE IF NOT EXISTS lumen_state (
  id TEXT PRIMARY KEY,         -- the user id
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
