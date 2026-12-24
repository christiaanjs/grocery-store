// Product lookups for pricing, cached per store so lists and plans don't wait on the chain.
import { getCachedProducts, saveCachedProduct } from "../db/queries.ts";
import type { PricedProduct, SupermarketProvider } from "./types.ts";

// Specials run for about a week: a day is current enough to use as it is.
export const FRESH_MS = 24 * 60 * 60 * 1000;
// Older than that is still shown, dated, while a new price is fetched behind it.
export const MAX_STALE_MS = 7 * FRESH_MS;
// One request per product; Workers cap requests per invocation.
const MAX_REQUESTS = 40;
const BATCH = 6;
// Background work is cut off 30s after the response, and a request can take 10s.
const MAX_REFRESHES = 18;
// Products per request when the chain can look up several at once.
const BATCH_LOOKUP_SIZE = 50;

/** Runs work after the response has been sent. */
export type Defer = (work: Promise<unknown>) => void;

export interface PriceOptions {
  defer?: Defer;
  // Use the provider's several-products-at-once lookup (env PRICE_BATCH_LOOKUP).
  batch?: boolean;
}

export interface LookedUp {
  product: PricedProduct;
  // When the price was fetched, set only once it is older than FRESH_MS.
  asOf?: string;
}

export interface Lookup {
  found: Map<string, LookedUp>;
  // Left unfetched because one call can only make so many requests.
  skipped: Set<string>;
}

// Fetches in batches and stores what comes back. A whole batch failing means the chain
// isn't answering: waiting out the rest would only run past the caller's time limit.
async function fetchAndStore(
  db: D1Database,
  provider: SupermarketProvider,
  storeId: string,
  productIds: string[],
  batchLookup: boolean,
  onProduct: (id: string, product: PricedProduct) => void = () => {},
): Promise<void> {
  const save = (id: string, product: PricedProduct) => {
    onProduct(id, product);
    return saveCachedProduct(db, provider.id, storeId, id, JSON.stringify(product), Date.now());
  };
  if (batchLookup && provider.getPrices) {
    for (let i = 0; i < productIds.length; i += BATCH_LOOKUP_SIZE) {
      const ids = productIds.slice(i, i + BATCH_LOOKUP_SIZE);
      try {
        const products = await provider.getPrices(storeId, ids);
        await Promise.all(products.filter((p) => ids.includes(p.productId)).map((p) => save(p.productId, p)));
      } catch (error) {
        console.error("Price lookup failed", { productIds: ids, error });
        return;
      }
    }
    return;
  }
  for (let i = 0; i < productIds.length; i += BATCH) {
    const batch = productIds.slice(i, i + BATCH);
    let failed = 0;
    await Promise.all(
      batch.map(async (id) => {
        try {
          await save(id, await provider.getProduct(storeId, id));
        } catch (error) {
          failed++;
          console.error("Price lookup failed", { productId: id, error });
        }
      }),
    );
    if (batch.length === BATCH && failed === BATCH) return;
  }
}

export async function lookupProducts(
  db: D1Database,
  provider: SupermarketProvider,
  storeId: string,
  productIds: string[],
  { defer = () => {}, batch = false }: PriceOptions = {},
): Promise<Lookup> {
  const batched = batch && provider.getPrices !== undefined;
  const maxRequested = batched ? Infinity : MAX_REQUESTS;
  const ids = [...new Set(productIds)];
  const cached = await getCachedProducts(db, provider.id, storeId, ids);
  const found = new Map<string, LookedUp>();
  const stale: string[] = [];
  const now = Date.now();
  for (const row of cached) {
    const age = now - row.fetched_at;
    if (age > MAX_STALE_MS) continue;
    const old = age > FRESH_MS;
    if (old) stale.push(row.product_id);
    found.set(row.product_id, {
      product: JSON.parse(row.data) as PricedProduct,
      ...(old ? { asOf: new Date(row.fetched_at).toISOString() } : {}),
    });
  }

  const missing = ids.filter((id) => !found.has(id));
  const wanted = missing.slice(0, maxRequested);
  await fetchAndStore(db, provider, storeId, wanted, batched, (id, product) => found.set(id, { product }));

  const refresh = batched ? stale : stale.slice(0, Math.min(MAX_REFRESHES, MAX_REQUESTS - wanted.length));
  if (refresh.length > 0) defer(fetchAndStore(db, provider, storeId, refresh, batched));

  return { found, skipped: new Set(missing.slice(wanted.length)) };
}
