import type { ToolDefinition, ToolResult } from "../../types.ts";
import {
  getIngredientMacrosByName,
  listPreferences,
  setPreference,
  upsertIngredientMacros,
} from "../../db/queries.ts";
import { DEFAULT_PROVIDER_ID, PROVIDERS, getProvider } from "../../supermarkets/index.ts";
import type { ProductDetail, ProductSummary, SupermarketProvider } from "../../supermarkets/types.ts";

const DEFAULT_RESULTS = 10;
const MAX_RESULTS = 20;
// Nutrition needs one extra request per product, so it is limited to the top few results.
const MAX_NUTRITION_LOOKUPS = 5;

const PROVIDER_SCHEMA = {
  type: "string",
  enum: PROVIDERS.map((p) => p.id),
  description: `Supermarket chain: ${PROVIDERS.map((p) => `${p.id} (${p.name})`).join(", ")}. Defaults to ${DEFAULT_PROVIDER_ID}.`,
};

export const SUPERMARKET_TOOLS: ToolDefinition[] = [
  {
    name: "supermarket_store_list",
    description:
      "Find a supermarket chain's stores, to change the household's saved store. Only needed when the user asks to change store, or another supermarket_ tool reports that none is selected.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        query: { type: "string", description: "Filter by store name or address, e.g. a suburb or city." },
      },
    },
  },
  {
    name: "supermarket_store_set",
    description: "Save the household's default store for a supermarket chain. It persists across conversations.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        store_id: { type: "string", description: "Store id from supermarket_store_list." },
      },
      required: ["store_id"],
    },
  },
  {
    name: "supermarket_product_search",
    description:
      "Search supermarket products, with prices. Set include_nutrition to compare the nutrition of the top results.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        query: { type: "string", description: "What to search for, e.g. 'greek yoghurt'." },
        max_results: { type: "number", description: `Defaults to ${DEFAULT_RESULTS}, at most ${MAX_RESULTS}.` },
        specials_only: { type: "boolean", description: "Only products on special." },
        include_nutrition: {
          type: "boolean",
          description: `Also return nutrition per 100g/ml for the first ${MAX_NUTRITION_LOOKUPS} results.`,
        },
      },
      required: ["query"],
    },
  },
  {
    name: "supermarket_product_get",
    description:
      "Get a supermarket product's ingredient list, allergen statement and nutrition panel. Fresh produce and meat often have no panel.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        product_id: { type: "string", description: "Product id from supermarket_product_search." },
      },
      required: ["product_id"],
    },
  },
  {
    name: "supermarket_macros_import",
    description:
      "Save a supermarket product's nutrition panel as the stored ingredient_macros profile for an ingredient, so food_log_add and food_log_log_meal can use it. Show the user which product you're using if the match isn't obvious.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        product_id: { type: "string", description: "Product id from supermarket_product_search." },
        name: {
          type: "string",
          description: "Ingredient name to store it under, exactly as used in meals and the pantry (e.g. 'greek yoghurt', not the product title).",
        },
        basis: {
          type: "string",
          enum: ["per_100", "per_serving"],
          description:
            "per_100 (default) stores values per 100g/ml. per_serving stores one pack serving as 1 'count', for ingredients measured by the piece such as eggs or sausages — only use it when one serving is one piece.",
        },
        overwrite: { type: "boolean", description: "Replace an existing profile with this name." },
      },
      required: ["product_id", "name"],
    },
  },
];

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function storePreferenceKey(provider: SupermarketProvider): string {
  return `supermarket_store:${provider.id}`;
}

// The preference's notes hold the store name, so it can be reported without calling the chain.
async function savedStore(
  db: D1Database,
  householdId: string,
  provider: SupermarketProvider,
): Promise<{ id: string; name: string | undefined } | null> {
  const [preference] = await listPreferences(db, householdId, storePreferenceKey(provider));
  if (!preference || !provider.isStoreId(preference.value)) return null;
  return { id: preference.value, name: preference.notes ?? undefined };
}

function toSearchResult(p: ProductSummary) {
  return {
    product_id: p.productId,
    name: p.name,
    brand: p.brand,
    size: p.size,
    price: p.price,
    unit_price: p.unitPrice,
    on_special: p.onSpecial || undefined,
    multi_buy: p.multiBuy,
    available_online: p.availableOnline,
  };
}

function toProductResult(p: ProductDetail) {
  const hasNutrition = p.nutrition.per_100 !== null || p.nutrition.per_serving !== null;
  return {
    product_id: p.productId,
    name: p.name,
    brand: p.brand,
    size: p.size,
    price: p.price,
    barcode: p.barcode,
    ingredients: p.ingredients,
    allergens: p.allergens,
    servings_per_pack: p.servingsPerPack,
    nutrition: hasNutrition ? p.nutrition : null,
  };
}

async function importMacros(
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
  provider: SupermarketProvider,
  storeId: string,
  productId: string,
): Promise<ToolResult> {
  const name = typeof args["name"] === "string" ? args["name"].trim() : "";
  if (name === "") return fail("name is required");
  const basis = args["basis"] ?? "per_100";
  if (basis !== "per_100" && basis !== "per_serving") return fail("basis must be 'per_100' or 'per_serving'");

  const existing = await getIngredientMacrosByName(db, householdId, name);
  if (existing && args["overwrite"] !== true) {
    return fail(
      `"${existing.name}" already has a stored profile (${existing.calories} kcal per ${existing.serving_size} ${existing.serving_unit}, ${existing.source_label ?? "entered manually"}). Pass overwrite: true to replace it, or use a different name.`,
    );
  }

  const product = await provider.getProduct(storeId, productId);
  const panel = product.nutrition[basis];
  const label = [product.brand, product.name, product.size].filter(Boolean).join(" ");
  if (!panel || panel.calories === null) {
    return fail(
      `${provider.name} has no usable ${basis} nutrition panel for "${label}". Try another product, or enter values with ingredient_macros_set.`,
    );
  }
  if (panel.preparation === "prepared") {
    return fail(
      `The only panel for "${label}" describes the prepared food, not the product as sold, so logging it by pack weight would be wrong. Enter values with ingredient_macros_set instead.`,
    );
  }

  const macros = await upsertIngredientMacros(db, householdId, {
    name,
    servingSize: basis === "per_serving" ? 1 : panel.serving_size,
    servingUnit: basis === "per_serving" ? "count" : panel.serving_unit,
    calories: panel.calories,
    proteinG: panel.protein_g,
    carbsG: panel.carbs_g,
    fatG: panel.fat_g,
    fiberG: panel.fiber_g,
    saturatedFatG: panel.saturated_fat_g,
    sodiumMg: panel.sodium_mg,
    source: { source: provider.id, ref: product.productId, label },
  });

  return json({
    name: macros.name,
    serving_size: macros.serving_size,
    serving_unit: macros.serving_unit,
    calories: macros.calories,
    protein_g: macros.protein_g,
    carbs_g: macros.carbs_g,
    fat_g: macros.fat_g,
    fiber_g: macros.fiber_g,
    saturated_fat_g: macros.saturated_fat_g,
    sodium_mg: macros.sodium_mg,
    source: macros.source,
    source_ref: macros.source_ref,
    source_label: macros.source_label,
    ...(basis === "per_serving" ? { one_count_is: `${panel.serving_size} ${panel.serving_unit}` } : {}),
  });
}

async function dispatch(
  name: string,
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
): Promise<ToolResult> {
  const providerId = args["provider"] ?? DEFAULT_PROVIDER_ID;
  const provider = typeof providerId === "string" ? getProvider(providerId) : undefined;
  if (!provider) return fail(`Unknown provider — use one of: ${PROVIDERS.map((p) => p.id).join(", ")}`);

  if (name === "supermarket_store_list" || name === "supermarket_store_set") {
    const stores = await provider.listStores();
    if (name === "supermarket_store_set") {
      const store = stores.find((s) => s.id === args["store_id"]);
      if (!store) return fail("Unknown store_id — get one from supermarket_store_list");
      await setPreference(db, householdId, storePreferenceKey(provider), store.id, store.name);
      return json({ provider: provider.id, store });
    }
    const words = typeof args["query"] === "string" ? args["query"].toLowerCase().split(/\s+/) : [];
    return json({
      provider: provider.id,
      current_store_id: (await savedStore(db, householdId, provider))?.id ?? null,
      stores: stores.filter((s) => {
        const text = `${s.name} ${s.address ?? ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    });
  }

  const store = await savedStore(db, householdId, provider);
  if (!store) {
    return fail(
      `No ${provider.name} store selected — ask the user where they shop, then use supermarket_store_list and supermarket_store_set (or they can choose it in the web app under Integrations)`,
    );
  }
  const storeId = store.id;

  if (name === "supermarket_product_search") {
    const query = typeof args["query"] === "string" ? args["query"].trim() : "";
    if (query === "") return fail("query is required");
    const requested = typeof args["max_results"] === "number" ? Math.floor(args["max_results"]) : DEFAULT_RESULTS;
    const { products, totalMatches } = await provider.searchProducts(storeId, query, {
      maxResults: Math.min(Math.max(requested, 1), MAX_RESULTS),
      specialsOnly: args["specials_only"] === true,
    });
    const results = await Promise.all(
      products.map(async (p, i) => {
        const result = toSearchResult(p);
        if (args["include_nutrition"] !== true || i >= MAX_NUTRITION_LOOKUPS) return result;
        if (!provider.isProductId(p.productId)) return result;
        try {
          const detail = await provider.getProduct(storeId, p.productId);
          return { ...result, nutrition_per_100: detail.nutrition.per_100 };
        } catch (error) {
          // One failed lookup shouldn't discard the whole search.
          return { ...result, nutrition_error: error instanceof Error ? error.message : String(error) };
        }
      }),
    );
    return json({ provider: provider.id, store: store.name, total_matches: totalMatches, products: results });
  }

  const productId = typeof args["product_id"] === "string" ? args["product_id"] : "";
  if (!provider.isProductId(productId)) {
    return fail("product_id is required, in the form returned by supermarket_product_search");
  }
  if (name === "supermarket_product_get") return json(toProductResult(await provider.getProduct(storeId, productId)));
  if (name === "supermarket_macros_import") return importMacros(args, db, householdId, provider, storeId, productId);
  return fail(`Unknown tool: ${name}`);
}

export async function handleSupermarketTool(
  name: string,
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
): Promise<ToolResult> {
  try {
    return await dispatch(name, args, db, householdId);
  } catch (error) {
    console.error("Supermarket tool failed", { tool: name, error });
    return fail(error instanceof Error ? error.message : String(error));
  }
}
