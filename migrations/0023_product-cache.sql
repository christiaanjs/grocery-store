-- Supermarket prices, cached per store.
CREATE TABLE product_cache (
  provider TEXT NOT NULL,       -- supermarket provider id, e.g. 'newworld'
  store_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  data TEXT NOT NULL,           -- JSON ProductDetail, public store data
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (provider, store_id, product_id)
);
