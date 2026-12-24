-- Several meals per day (one per slot), each with the number of people it feeds.
-- Existing meals become dinners.
CREATE TABLE meal_entries_v2 (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  date TEXT NOT NULL,
  slot TEXT NOT NULL DEFAULT 'dinner',
  name TEXT NOT NULL,
  ingredients TEXT,
  steps TEXT,
  servings REAL,
  created_at INTEGER NOT NULL,
  UNIQUE(household_id, date, slot)
);

INSERT INTO meal_entries_v2 (id, household_id, date, name, ingredients, steps, created_at)
SELECT id, household_id, date, name, ingredients, steps, created_at FROM meal_entries;

DROP TABLE meal_entries;
ALTER TABLE meal_entries_v2 RENAME TO meal_entries;
CREATE INDEX idx_meal_entries_household_date ON meal_entries(household_id, date);

ALTER TABLE meal_feedback ADD COLUMN slot TEXT NOT NULL DEFAULT 'dinner';
DROP INDEX idx_meal_feedback_unique;
CREATE UNIQUE INDEX idx_meal_feedback_unique ON meal_feedback(household_id, date, slot, ifnull(meal_snapshot, ''));
