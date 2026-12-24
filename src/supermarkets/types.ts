// The shapes every supermarket provider maps its own API into. The supermarket_*
// MCP tools only see these. Money is in dollars.

export interface Store {
  id: string;
  name: string;
  address?: string;
}

export interface Pricing {
  /** What one pack (or one kg) costs today, including any single-item special. */
  price?: number;
  /** The non-special price, only set when `price` is lower. */
  regularPrice?: number;
  /** The special needs the chain's loyalty card. */
  cardRequired?: boolean;
  multiBuy?: { quantity: number; total: number; limit?: number; cardRequired?: boolean };
  soldBy: "each" | "kg";
}

export interface ProductSummary extends Pricing {
  productId: string;
  name?: string;
  brand?: string;
  size?: string;
  unitPrice?: string; // already formatted, e.g. "$1.21/100g", before any special
  onSpecial: boolean;
  categories?: string[]; // broadest first
  availableOnline?: boolean;
}

export interface NutritionPanel {
  serving_size: number;
  serving_unit: "g" | "ml";
  // "prepared" values describe the made-up food (e.g. diluted stock), not what's in the pack.
  preparation: "as_sold" | "prepared";
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  saturated_fat_g: number | null;
  sodium_mg: number | null;
  sugar_g: number | null;
}

/** A pack's nutrition per 100g/ml and per serving. Either may be absent. */
export interface Nutrition {
  per_100: NutritionPanel | null;
  per_serving: NutritionPanel | null;
}

/** What pricing needs to know about a product. */
export interface PricedProduct extends Pricing {
  productId: string;
  name?: string;
  brand?: string;
  size?: string;
  /** Typical weight of one piece, for products sold by weight. */
  averageUnitGrams?: number;
  servingsPerPack?: number;
  // Only from a product detail request.
  nutrition?: Nutrition;
}

export interface ProductDetail extends PricedProduct {
  barcode?: string;
  ingredients: string | null;
  allergens: string | null;
  nutrition: Nutrition;
}

export interface SearchOptions {
  maxResults: number;
  specialsOnly: boolean;
}

/**
 * One supermarket chain. Methods throw on API failure.
 *
 * Store and product ids are chain-specific and end up in URLs and query filters,
 * so callers must check them with isStoreId / isProductId before passing them in.
 */
export interface SupermarketProvider {
  readonly id: string; // stable: stored in preferences and ingredient_macros.source
  readonly name: string;
  isStoreId(value: string): boolean;
  isProductId(value: string): boolean;
  /** The product's page on the chain's website. */
  productUrl(productId: string): string;
  listStores(): Promise<Store[]>;
  searchProducts(
    storeId: string,
    query: string,
    opts: SearchOptions,
  ): Promise<{ products: ProductSummary[]; totalMatches: number }>;
  getProduct(storeId: string, productId: string): Promise<ProductDetail>;
  /** Prices for several products in one request. Unknown ids are left out. */
  getPrices?(storeId: string, productIds: string[]): Promise<PricedProduct[]>;
}
