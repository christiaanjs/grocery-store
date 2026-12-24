// Product lookups for pricing, cached per store so lists and plans don't wait on the chain.
import { getCachedProducts, saveCachedProduct } from "../db/queries.ts";
import type { ProductDetail, SupermarketProvider } from "./types.ts";

// Specials run for about a week: a day is current enough to use as it is.
export const FRESH_MS = 24 * 60 * 60 * 1000;
// Older than that is still shown, dated, while a new price is fetched behind it.
export const MAX_STALE_MS = 7 * FRESH_MS;
// One request per product; Workers cap requests per invocation.
const MAX_REQUESTS = 40;
const BATCH = 6;
// Background work is cut off 30s after the response, and a request can take 10s.
const MAX_REFRESHES = 18;

/** Runs work after the response has been sent. */
export type Defer = (work: Promise<unknown>) => void;

export interface LookedUp {
  product: ProductDetail;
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
  onProduct: (id: string, product: ProductDetail) => void = () => {},
): Promise<void> {
  for (let i = 0; i < productIds.length; i += BATCH) {
    const batch = productIds.slice(i, i + BATCH);
    let failed = 0;
    await Promise.all(
      batch.map(async (id) => {
        try {
          const product = await provider.getProduct(storeId, id);
          onProduct(id, product);
          await saveCachedProduct(db, provider.id, storeId, id, JSON.stringify(product), Date.now());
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
  defer: Defer = () => {},
): Promise<Lookup> {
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
      product: JSON.parse(row.data) as ProductDetail,
      ...(old ? { asOf: new Date(row.fetched_at).toISOString() } : {}),
    });
  }

  const missing = ids.filter((id) => !found.has(id));
  const wanted = missing.slice(0, MAX_REQUESTS);
  await fetchAndStore(db, provider, storeId, wanted, (id, product) => found.set(id, { product }));

  const refresh = stale.slice(0, Math.min(MAX_REFRESHES, MAX_REQUESTS - wanted.length));
  if (refresh.length > 0) defer(fetchAndStore(db, provider, storeId, refresh));

  return { found, skipped: new Set(missing.slice(MAX_REQUESTS)) };
}
