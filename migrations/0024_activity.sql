-- Activity calories, per user: entered by hand or imported from Strava.
CREATE TABLE activity_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,           -- ISO date the activity counts towards
  source TEXT NOT NULL DEFAULT 'manual',  -- 'manual' or 'strava'
  source_ref TEXT,              -- Strava activity id
  name TEXT NOT NULL,
  calories REAL NOT NULL,
  created_at INTEGER NOT NULL   -- for imports, when fetched: retention counts from here
);

CREATE INDEX idx_activity_user_date ON activity_entries(user_id, date);
CREATE UNIQUE INDEX idx_activity_source_ref ON activity_entries(user_id, source, source_ref) WHERE source_ref IS NOT NULL;

CREATE TABLE activity_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  calorie_share REAL NOT NULL,      -- share of activity calories eaten back, 0 to 1
  use_base_target INTEGER NOT NULL, -- 1 = compare against base calories plus activity
  updated_at INTEGER NOT NULL
);

CREATE TABLE strava_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  athlete_name TEXT,
  encrypted_tokens TEXT NOT NULL,   -- JSON {access_token, refresh_token}
  token_iv TEXT NOT NULL,
  expires_at INTEGER NOT NULL,      -- access token expiry, epoch seconds
  updated_at INTEGER NOT NULL
);
