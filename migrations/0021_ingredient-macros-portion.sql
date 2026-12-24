-- The amount usually eaten, used as the default when logging. Distinct from
-- serving_size/serving_unit, which say what amount the nutrition values are for.
ALTER TABLE ingredient_macros ADD COLUMN portion_size REAL;
ALTER TABLE ingredient_macros ADD COLUMN portion_unit TEXT;
