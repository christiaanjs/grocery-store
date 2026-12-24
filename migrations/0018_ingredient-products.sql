-- Which supermarket product a household buys for an ingredient. Prices are not
-- stored: they're looked up live so specials are reflected.
CREATE TABLE ingredient_products (
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,           -- ingredient name, matched case-insensitively
  provider TEXT NOT NULL,       -- supermarket provider id, e.g. 'newworld'
  product_id TEXT NOT NULL,
  label TEXT NOT NULL,          -- brand, name and size at the time of linking
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_ingredient_products_unique ON ingredient_products(household_id, provider, LOWER(name));
