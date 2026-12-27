-- Canonical schema — apply via migrations, never edit D1 directly

CREATE TABLE households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,          -- GitHub user ID (oauth sub)
  email TEXT CHECK(email IS NULL OR email = lower(email)),
  household_id TEXT NOT NULL REFERENCES households(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE pantry_items (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  category TEXT,                -- 'produce', 'dairy', 'pantry', etc.
  quantity REAL,
  unit TEXT,                    -- 'g', 'ml', 'count', etc.
  in_stock INTEGER NOT NULL DEFAULT 1,  -- 0 = run out
  keep_in_stock INTEGER NOT NULL DEFAULT 0,  -- 1 = always restock when out
  updated_at INTEGER NOT NULL
);

CREATE TABLE meal_entries (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  date TEXT NOT NULL,           -- ISO date of the actual day, e.g. '2026-05-07'
  slot TEXT NOT NULL DEFAULT 'dinner',  -- 'breakfast', 'lunch', 'dinner' or 'snack'
  name TEXT NOT NULL,
  ingredients TEXT,             -- JSON: [{name, quantity?, unit?}]
  steps TEXT,                   -- JSON: string[]
  servings REAL,                -- people it feeds; NULL uses the household default
  created_at INTEGER NOT NULL,
  UNIQUE(household_id, date, slot)
);

CREATE TABLE preferences (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  notes TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE(household_id, key)
);

CREATE TABLE preference_history (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  preference_key TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  changed_at INTEGER NOT NULL
);

CREATE TABLE meal_feedback (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  date TEXT NOT NULL,
  rating INTEGER,      -- 1-5, nullable
  notes TEXT,
  tags TEXT,           -- JSON: string[]
  meal_snapshot TEXT,  -- JSON snapshot of meal_entries row at feedback creation time
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  slot TEXT NOT NULL DEFAULT 'dinner'
  -- uniqueness enforced by idx_meal_feedback_unique (expression index with ifnull)
);

CREATE TABLE ingredient_macros (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  serving_size REAL NOT NULL DEFAULT 100,
  serving_unit TEXT NOT NULL DEFAULT 'g',
  calories REAL NOT NULL,
  protein_g REAL,
  carbs_g REAL,
  fat_g REAL,
  fiber_g REAL,
  saturated_fat_g REAL,
  sodium_mg REAL,
  updated_at INTEGER NOT NULL,
  source TEXT,                  -- supermarket provider id (e.g. 'newworld') when imported, NULL when entered manually
  source_ref TEXT,              -- supermarket product id
  source_label TEXT,            -- brand, name and size of that product
  unit_size REAL,               -- size of one piece, e.g. 46 for an egg
  unit_size_unit TEXT,          -- 'g' or 'ml'
  portion_size REAL,            -- amount usually eaten, the logging default
  portion_unit TEXT
);

CREATE TABLE food_log_entries (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  date TEXT NOT NULL,           -- ISO date the food was logged against
  meal_category TEXT NOT NULL DEFAULT 'other',  -- freeform: 'breakfast', 'lunch', 'dinner', 'snack', or custom
  name TEXT NOT NULL,
  quantity REAL,
  unit TEXT,
  calories REAL NOT NULL,
  protein_g REAL,
  carbs_g REAL,
  fat_g REAL,
  fiber_g REAL,
  saturated_fat_g REAL,
  sodium_mg REAL,
  created_at INTEGER NOT NULL,
  missing_ingredients TEXT,     -- JSON string[] left out of a logged meal
  partial_fields TEXT           -- JSON string[] of fields only partly known
);

CREATE TABLE oauth_identities (
  provider    TEXT NOT NULL,  -- 'github', 'google', etc.
  provider_id TEXT NOT NULL,  -- provider's user ID (string)
  user_id     TEXT NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_id)
);

CREATE INDEX idx_oauth_identities_user ON oauth_identities(user_id);
CREATE UNIQUE INDEX idx_users_email ON users(email) WHERE email IS NOT NULL;

CREATE INDEX idx_pantry_household ON pantry_items(household_id);
CREATE UNIQUE INDEX idx_pantry_unique_name_household ON pantry_items(household_id, LOWER(name));
CREATE INDEX idx_meal_entries_household_date ON meal_entries(household_id, date);
CREATE INDEX idx_preferences_household ON preferences(household_id);
CREATE INDEX idx_preference_history_household ON preference_history(household_id, preference_key);
CREATE INDEX idx_meal_feedback_household ON meal_feedback(household_id);
CREATE INDEX idx_meal_feedback_date ON meal_feedback(household_id, date);
CREATE UNIQUE INDEX idx_meal_feedback_unique ON meal_feedback(household_id, date, slot, ifnull(meal_snapshot, ''));

CREATE UNIQUE INDEX idx_ingredient_macros_unique_name ON ingredient_macros(household_id, LOWER(name));
CREATE INDEX idx_food_log_household_date ON food_log_entries(household_id, date);

CREATE TABLE ingredient_products (
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,           -- ingredient name, matched case-insensitively
  provider TEXT NOT NULL,       -- supermarket provider id, e.g. 'newworld'
  product_id TEXT NOT NULL,
  label TEXT NOT NULL,          -- brand, name and size at the time of linking
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_ingredient_products_unique ON ingredient_products(household_id, provider, LOWER(name));

CREATE TABLE ingredient_aliases (
  household_id TEXT NOT NULL REFERENCES households(id),
  alias TEXT NOT NULL,
  name TEXT NOT NULL,           -- the ingredient's main name
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_ingredient_aliases_unique ON ingredient_aliases(household_id, LOWER(alias));

CREATE TABLE product_cache (
  provider TEXT NOT NULL,       -- supermarket provider id, e.g. 'newworld'
  store_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  data TEXT NOT NULL,           -- JSON ProductDetail, public store data
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (provider, store_id, product_id)
);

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
