// Minimal client for New World's (Foodstuffs NZ) anonymous online-shopping API.
// Unofficial and undocumented: it can change without notice. Endpoint shapes follow
// the trundler-mcp Foodstuffs provider; the guest token comes from a plain POST
// (trundler shells out to curl for it, which a Worker can't do).

const SITE = "https://www.newworld.co.nz";
const API = "https://api-prod.newworld.co.nz/v1/edge";
const TIMEOUT_MS = 10_000;

export interface NwStore {
  id: string;
  name: string;
  address?: string;
}

export interface NwSearchProduct {
  productId: string;
  name?: string;
  brand?: string;
  displayName?: string;
  availability?: string[];
  singlePrice?: {
    price?: number; // cents
    promoId?: string;
    comparativePrice?: { pricePerUnit?: number; measureDescription?: string };
  };
  promotions?: Array<{ rewardValue?: number; threshold?: number }>;
}

export interface NwNutrient {
  nutrientType: string;
  qtyContained?: number;
  nutrientUom: string;
  nutrientBasisQty: number;
  nutrientBasisQtyUom: string;
  nutrientBasisQuantityType: "BY_MEASURE" | "BY_SERVING";
  preparationState?: "PREPARED" | "UNPREPARED";
  servingSizes?: Array<{ uomToValue?: { uom?: string; value?: number } }>;
}

export interface NwProductDetail {
  productId: string;
  name?: string;
  brand?: string;
  displayName?: string;
  sku?: string; // barcode for packaged goods, a short PLU code for fresh items
  price?: number; // cents
  ingredientStatement?: string;
  allergenStatement?: string;
  nutritionalInfo?: { noServesPerPack?: number; nutrients?: NwNutrient[] };
}

let cachedToken: { token: string; expiresAt: number } | null = null;

const baseHeaders = {
  "User-Agent": "Mozilla/5.0 (compatible; grocery-store-mcp)",
  Accept: "application/json",
  "Content-Type": "application/json",
  Origin: SITE,
  Referer: `${SITE}/`,
};

async function guestToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt - Date.now() > 60_000) return cachedToken.token;
  const res = await fetch(`${SITE}/api/user/get-current-user`, {
    method: "POST",
    headers: baseHeaders,
    body: "{}",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`New World guest token request failed (HTTP ${res.status})`);
  const body = (await res.json()) as { access_token?: string; expires_time?: string };
  if (!body.access_token) throw new Error("New World returned no guest token");
  const expiresAt = Date.parse(body.expires_time ?? "");
  cachedToken = {
    token: body.access_token,
    expiresAt: Number.isNaN(expiresAt) ? Date.now() + 10 * 60_000 : expiresAt,
  };
  return cachedToken.token;
}

async function apiFetch<T>(path: string, body?: unknown): Promise<T> {
  const request = async () =>
    fetch(API + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...baseHeaders, Authorization: `Bearer ${await guestToken()}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  let res = await request();
  if (res.status === 401) {
    cachedToken = null;
    res = await request();
  }
  if (!res.ok) throw new Error(`New World API request failed (HTTP ${res.status})`);
  return (await res.json()) as T;
}

export async function listStores(): Promise<NwStore[]> {
  const raw = await apiFetch<NwStore[] | { stores?: NwStore[] }>("/store");
  return Array.isArray(raw) ? raw : (raw.stores ?? []);
}

// Callers must validate storeId: it is interpolated into the search filter and URL paths.
export async function searchProducts(
  storeId: string,
  query: string,
  opts: { maxResults: number; specialsOnly: boolean },
): Promise<{ products: NwSearchProduct[]; totalHits: number }> {
  const filters = opts.specialsOnly ? `stores:${storeId} AND onPromotion:${storeId}` : `stores:${storeId}`;
  const res = await apiFetch<{ products?: NwSearchProduct[]; totalHits?: number }>("/search/paginated/products", {
    algoliaQuery: {
      attributesToHighlight: [],
      attributesToRetrieve: ["productID", "Type"],
      filters,
      hitsPerPage: opts.maxResults,
      page: 0,
      query,
    },
    algoliaFacetQueries: [],
    storeId,
    hitsPerPage: opts.maxResults,
    page: 0,
    sortOrder: "NI_POPULARITY_ASC",
    tobaccoQuery: false,
  });
  const products = res.products ?? [];
  return { products, totalHits: res.totalHits ?? products.length };
}

export async function getProduct(storeId: string, productId: string): Promise<NwProductDetail> {
  return apiFetch<NwProductDetail>(`/store/${storeId}/product/${productId}`);
}
