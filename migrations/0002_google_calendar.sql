-- Google Calendar link. Apply with: wrangler d1 execute lumen --remote --file=migrations/0002_google_calendar.sql
CREATE TABLE IF NOT EXISTS google_calendar (
  user_id TEXT PRIMARY KEY,
  refresh_token_enc TEXT NOT NULL,   -- AES-GCM, key derived from JWT_SECRET
  calendar_id TEXT NOT NULL,         -- the dedicated "Lumen Job Search" calendar
  created_at TEXT NOT NULL
);
