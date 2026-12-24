-- What was left out of a logged entry, so partial totals stay visibly partial.
ALTER TABLE food_log_entries ADD COLUMN missing_ingredients TEXT; -- JSON string[]
ALTER TABLE food_log_entries ADD COLUMN partial_fields TEXT;      -- JSON string[] of macro fields

-- The size of one piece (e.g. an egg is 46 g), to convert between counts and weight.
ALTER TABLE ingredient_macros ADD COLUMN unit_size REAL;
ALTER TABLE ingredient_macros ADD COLUMN unit_size_unit TEXT;     -- 'g' or 'ml'
