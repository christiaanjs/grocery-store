-- One ingredient, many names. Pantry items, meal ingredients, product links and
-- nutrition profiles keep their own names; a name listed here as an alias counts as
-- the ingredient called `name`. Nothing else is rewritten, so a merge can be undone.
CREATE TABLE ingredient_aliases (
  household_id TEXT NOT NULL REFERENCES households(id),
  alias TEXT NOT NULL,
  name TEXT NOT NULL,           -- the ingredient's main name
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_ingredient_aliases_unique ON ingredient_aliases(household_id, LOWER(alias));
