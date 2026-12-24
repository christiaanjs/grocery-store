-- Provenance for ingredient macro profiles imported from a supermarket product.
-- All NULL for manually entered profiles.
ALTER TABLE ingredient_macros ADD COLUMN source TEXT;
ALTER TABLE ingredient_macros ADD COLUMN source_ref TEXT;
ALTER TABLE ingredient_macros ADD COLUMN source_label TEXT;
