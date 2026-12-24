// The shapes every supermarket provider maps its own API into. The supermarket_*
// MCP tools only see these. Money is in dollars.

export interface Store {
  id: string;
  name: string;
  address?: string;
}

export interface ProductSummary {
  productId: string;
  name?: string;
  brand?: string;
  size?: string;
  price?: number;
  unitPrice?: string; // already formatted, e.g. "$1.21/100g"
  onSpecial: boolean;
  multiBuy?: string;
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

export interface ProductDetail {
  productId: string;
  name?: string;
  brand?: string;
  size?: string;
  price?: number;
  barcode?: string;
  ingredients: string | null;
  allergens: string | null;
  servingsPerPack?: number;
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
  listStores(): Promise<Store[]>;
  searchProducts(
    storeId: string,
    query: string,
    opts: SearchOptions,
  ): Promise<{ products: ProductSummary[]; totalMatches: number }>;
  getProduct(storeId: string, productId: string): Promise<ProductDetail>;
}
