// Provider for Foodstuffs NZ's anonymous online-shopping API. New World, Pak'nSave and
// Four Square share it on different hosts; only New World is registered so far.
// Unofficial and undocumented: it can change without notice. Endpoint shapes follow
// the trundler-mcp Foodstuffs provider; the guest token comes from a plain POST
// (trundler shells out to curl for it, which a Worker can't do).

import { parseNutrition } from "./foodstuffs-nutrition.ts";
import type { Pricing, PricedProduct,
  ProductDetail, ProductSummary, SearchOptions, Store, SupermarketProvider } from "./types.ts";
import { rankByRelevance } from "./rank.ts";

const TIMEOUT_MS = 10_000;
const SEARCH_POOL = 50;
const STORE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_ID_PATTERN = /^\d+-[A-Z]+-[0-9A-Z]+$/;

export interface FoodstuffsBanner {
  id: string;
  name: string;
  site: string;
  api: string;
  urlSuffix: string; // ends the product ids in website addresses
}

export const NEW_WORLD: FoodstuffsBanner = {
  id: "newworld",
  name: "New World",
  site: "https://www.newworld.co.nz",
  api: "https://api-prod.newworld.co.nz/v1/edge",
  urlSuffix: "nw",
};

export interface NwPromotion {
  rewardType?: string; // only NEW_PRICE is understood
  rewardValue?: number; // cents: the new price, or the total for `threshold` items
  threshold?: number; // >1 for multi-buy
  limit?: number; // most items the promotion applies to; 0 = no limit
  cardDependencyFlag?: boolean; // needs a Clubcard
}

// Product detail describes the same promotions in a nested shape.
export interface NwDetailPromotion {
  rewardType?: string;
  cardDependencyFlag?: boolean;
  promotionActivationLimit?: number;
  promotionRewards?: Array<{
    rewardValue?: number;
    promotionConditions?: Array<{ thresholdQuantity?: number }>;
  }>;
}

export interface NwSearchProduct {
  productId: string;
  name?: string;
  brand?: string;
  displayName?: string;
  availability?: string[];
  saleType?: string; // UNITS, WEIGHT or BOTH
  categoryTrees?: Array<{ level0?: string; level1?: string; level2?: string }>;
  singlePrice?: {
    price?: number; // cents
    promoId?: string;
    comparativePrice?: { pricePerUnit?: number; measureDescription?: string };
  };
  promotions?: NwPromotion[];
  variableWeight?: { averageWeight?: number; unitOfMeasure?: string }; // batch lookup only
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
  price?: number; // cents, before any Clubcard special
  saleType?: string;
  promotionList?: NwDetailPromotion[]; // `promotions` here is only a summary object
  weighable?: { avgWeightPerUnit?: number; avgWeightUoM?: string };
  ingredientStatement?: string;
  allergenStatement?: string;
  nutritionalInfo?: { noServesPerPack?: number; nutrients?: NwNutrient[] };
}

function dollars(cents: number | undefined): number | undefined {
  return cents === undefined ? undefined : Math.round(cents) / 100;
}

function fromDetail(promotions: NwDetailPromotion[] = []): NwPromotion[] {
  return promotions.flatMap((p) =>
    (p.promotionRewards ?? []).map((reward) => ({
      rewardType: p.rewardType,
      rewardValue: reward.rewardValue,
      threshold: reward.promotionConditions?.[0]?.thresholdQuantity,
      limit: p.promotionActivationLimit,
      cardDependencyFlag: p.cardDependencyFlag,
    })),
  );
}

// Foodstuffs' `price` is the shelf price: Clubcard specials only appear in the promotions.
function toPricing(
  shelfCents: number | undefined,
  saleType: string | undefined,
  promotions: NwPromotion[] = [],
): Pricing {
  const usable = promotions.filter((p) => p.rewardType === "NEW_PRICE" && p.rewardValue !== undefined);
  const cheapest = (list: NwPromotion[]) =>
    list.sort((a, b) => a.rewardValue! / (a.threshold ?? 1) - b.rewardValue! / (b.threshold ?? 1))[0];
  const single = cheapest(usable.filter((p) => (p.threshold ?? 1) <= 1));
  const multi = cheapest(usable.filter((p) => (p.threshold ?? 1) > 1));
  const special =
    single && (shelfCents === undefined || single.rewardValue! <= shelfCents) ? single : undefined;
  const current = special?.rewardValue ?? shelfCents;
  return {
    price: dollars(current),
    regularPrice: shelfCents !== undefined && current! < shelfCents ? dollars(shelfCents) : undefined,
    cardRequired: special?.cardDependencyFlag || undefined,
    multiBuy: multi
      ? {
          quantity: multi.threshold!,
          total: dollars(multi.rewardValue)!,
          limit: multi.limit || undefined,
          cardRequired: multi.cardDependencyFlag || undefined,
        }
      : undefined,
    soldBy: saleType === "WEIGHT" || saleType === "BOTH" ? "kg" : "each",
  };
}

function toSummary(p: NwSearchProduct): ProductSummary {
  const comparative = p.singlePrice?.comparativePrice;
  return {
    ...toPricing(p.singlePrice?.price, p.saleType, p.promotions),
    productId: p.productId,
    name: p.name,
    brand: p.brand,
    size: p.displayName,
    categories: [p.categoryTrees?.[0]?.level0, p.categoryTrees?.[0]?.level1, p.categoryTrees?.[0]?.level2].filter(
      (c): c is string => Boolean(c),
    ),
    unitPrice:
      comparative?.pricePerUnit !== undefined
        ? `$${(comparative.pricePerUnit / 100).toFixed(2)}/${comparative.measureDescription ?? "unit"}`
        : undefined,
    onSpecial: Boolean(p.singlePrice?.promoId) || (p.promotions?.length ?? 0) > 0,
    availableOnline: p.availability?.includes("ONLINE"),
  };
}

export class FoodstuffsProvider implements SupermarketProvider {
  readonly id: string;
  readonly name: string;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly banner: FoodstuffsBanner) {
    this.id = banner.id;
    this.name = banner.name;
  }

  isStoreId(value: string): boolean {
    return STORE_ID_PATTERN.test(value);
  }

  isProductId(value: string): boolean {
    return PRODUCT_ID_PATTERN.test(value);
  }

  // The website writes "5223553-EA-000" as "5223553_ea_000nw".
  productUrl(productId: string): string {
    const slug = productId.toLowerCase().replaceAll("-", "_");
    return `${this.banner.site}/shop/product/${slug}${this.banner.urlSuffix}`;
  }

  async listStores(): Promise<Store[]> {
    const raw = await this.apiFetch<Store[] | { stores?: Store[] }>("/store");
    const stores = Array.isArray(raw) ? raw : (raw.stores ?? []);
    return stores.map((s) => ({ id: s.id, name: s.name, address: s.address }));
  }

  async searchProducts(
    storeId: string,
    query: string,
    opts: SearchOptions,
  ): Promise<{ products: ProductSummary[]; totalMatches: number }> {
    const filters = opts.specialsOnly ? `stores:${storeId} AND onPromotion:${storeId}` : `stores:${storeId}`;
    // The chain orders by popularity, so look past the first few for the staple itself.
    const pool = Math.max(opts.maxResults, SEARCH_POOL);
    const res = await this.apiFetch<{ products?: NwSearchProduct[]; totalHits?: number }>(
      "/search/paginated/products",
      {
        algoliaQuery: {
          attributesToHighlight: [],
          attributesToRetrieve: ["productID", "Type"],
          filters,
          hitsPerPage: pool,
          page: 0,
          query,
        },
        algoliaFacetQueries: [],
        storeId,
        hitsPerPage: pool,
        page: 0,
        sortOrder: "NI_POPULARITY_ASC",
        tobaccoQuery: false,
      },
    );
    const products = (res.products ?? []).map(toSummary);
    return {
      products: rankByRelevance(products, query).slice(0, opts.maxResults),
      totalMatches: res.totalHits ?? products.length,
    };
  }

  async getProduct(storeId: string, productId: string): Promise<ProductDetail> {
    const p = await this.apiFetch<NwProductDetail>(`/store/${storeId}/product/${productId}`);
    const { avgWeightPerUnit, avgWeightUoM } = p.weighable ?? {};
    return {
      ...toPricing(p.price, p.saleType, fromDetail(p.promotionList)),
      productId: p.productId,
      name: p.name,
      brand: p.brand,
      size: p.displayName,
      averageUnitGrams: avgWeightUoM === "g" ? avgWeightPerUnit : undefined,
      barcode: p.sku && p.sku.length >= 8 ? p.sku : undefined,
      ingredients: p.ingredientStatement ?? null,
      allergens: p.allergenStatement ?? null,
      servingsPerPack: p.nutritionalInfo?.noServesPerPack,
      nutrition: parseNutrition(p),
    };
  }

  async getPrices(storeId: string, productIds: string[]): Promise<PricedProduct[]> {
    const res = await this.apiFetch<{ products?: NwSearchProduct[] }>(`/store/${storeId}/decorateProducts`, {
      productIds,
    });
    return (res.products ?? []).map((p) => {
      const { averageWeight, unitOfMeasure } = p.variableWeight ?? {};
      return {
        ...toPricing(p.singlePrice?.price, p.saleType, p.promotions),
        productId: p.productId,
        name: p.name,
        brand: p.brand,
        size: p.displayName,
        averageUnitGrams: unitOfMeasure === "g" ? averageWeight : undefined,
      };
    });
  }

  private headers(): Record<string, string> {
    return {
      "User-Agent": "Mozilla/5.0 (compatible; grocery-store-mcp)",
      Accept: "application/json",
      "Content-Type": "application/json",
      Origin: this.banner.site,
      Referer: `${this.banner.site}/`,
    };
  }

  private async guestToken(): Promise<string> {
    if (this.token && this.token.expiresAt - Date.now() > 60_000) return this.token.value;
    const res = await fetch(`${this.banner.site}/api/user/get-current-user`, {
      method: "POST",
      headers: this.headers(),
      body: "{}",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${this.name} guest token request failed (HTTP ${res.status})`);
    const body = (await res.json()) as { access_token?: string; expires_time?: string };
    if (!body.access_token) throw new Error(`${this.name} returned no guest token`);
    const expiresAt = Date.parse(body.expires_time ?? "");
    this.token = {
      value: body.access_token,
      expiresAt: Number.isNaN(expiresAt) ? Date.now() + 10 * 60_000 : expiresAt,
    };
    return this.token.value;
  }

  private async apiFetch<T>(path: string, body?: unknown): Promise<T> {
    const request = async () =>
      fetch(this.banner.api + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { ...this.headers(), Authorization: `Bearer ${await this.guestToken()}` },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    let res = await request();
    if (res.status === 401) {
      this.token = null;
      res = await request();
    }
    if (!res.ok) throw new Error(`${this.name} API request failed (HTTP ${res.status})`);
    return (await res.json()) as T;
  }
}
