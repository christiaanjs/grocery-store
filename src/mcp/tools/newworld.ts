import type { ToolDefinition, ToolResult } from "../../types.ts";
import {
  getIngredientMacrosByName,
  listPreferences,
  setPreference,
  upsertIngredientMacros,
} from "../../db/queries.ts";
import { getProduct, listStores, searchProducts } from "../../newworld/client.ts";
import type { NwProductDetail, NwSearchProduct } from "../../newworld/client.ts";
import { parseNutrition } from "../../newworld/nutrition.ts";

const STORE_PREFERENCE_KEY = "newworld_store_id";
const DEFAULT_RESULTS = 10;
const MAX_RESULTS = 20;
// Nutrition needs one extra request per product, so it is limited to the top few results.
const MAX_NUTRITION_LOOKUPS = 5;

const STORE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_ID_PATTERN = /^\d+-[A-Z]+-[0-9A-Z]+$/;

export const NEWWORLD_TOOLS: ToolDefinition[] = [
  {
    name: "newworld_store_list",
    description:
      "Find New World (NZ supermarket) stores. Prices and stock are per store, so pick one with newworld_store_set before searching.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Filter by store name or address, e.g. a suburb or city." } },
    },
  },
  {
    name: "newworld_store_set",
    description: "Save the household's New World store, used by the other newworld_ tools.",
    inputSchema: {
      type: "object",
      properties: { store_id: { type: "string", description: "Store id from newworld_store_list." } },
      required: ["store_id"],
    },
  },
  {
    name: "newworld_product_search",
    description:
      "Search products sold at the household's New World store, with prices. Set include_nutrition to compare the nutrition of the top results.",
    inputSchema: {
      type: "object",
      properties: {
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
    name: "newworld_product_get",
    description:
      "Get a New World product's ingredient list, allergen statement and nutrition panel. Fresh produce and meat often have no panel.",
    inputSchema: {
      type: "object",
      properties: { product_id: { type: "string", description: "Product id from newworld_product_search." } },
      required: ["product_id"],
    },
  },
  {
    name: "newworld_macros_import",
    description:
      "Save a New World product's nutrition panel as the stored ingredient_macros profile for an ingredient, so food_log_add and food_log_log_meal can use it. Show the user which product you're using if the match isn't obvious.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string", description: "Product id from newworld_product_search." },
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

async function savedStoreId(db: D1Database, householdId: string): Promise<string | null> {
  const [preference] = await listPreferences(db, householdId, STORE_PREFERENCE_KEY);
  return preference && STORE_ID_PATTERN.test(preference.value) ? preference.value : null;
}

function dollars(cents: number | undefined): number | undefined {
  return cents === undefined ? undefined : Math.round(cents) / 100;
}

function toSearchResult(p: NwSearchProduct) {
  const comparative = p.singlePrice?.comparativePrice;
  const multiBuy = p.promotions?.find((promo) => (promo.threshold ?? 1) > 1 && promo.rewardValue !== undefined);
  return {
    product_id: p.productId,
    name: p.name,
    brand: p.brand,
    size: p.displayName,
    price: dollars(p.singlePrice?.price),
    unit_price:
      comparative?.pricePerUnit !== undefined
        ? `$${(comparative.pricePerUnit / 100).toFixed(2)}/${comparative.measureDescription ?? "unit"}`
        : undefined,
    on_special: Boolean(p.singlePrice?.promoId) || (p.promotions?.length ?? 0) > 0 || undefined,
    multi_buy: multiBuy ? `${multiBuy.threshold} for $${(multiBuy.rewardValue! / 100).toFixed(2)}` : undefined,
    available_online: p.availability?.includes("ONLINE"),
  };
}

function toProductResult(p: NwProductDetail) {
  const nutrition = parseNutrition(p);
  const hasNutrition = nutrition.per_100 !== null || nutrition.per_serving !== null;
  return {
    product_id: p.productId,
    name: p.name,
    brand: p.brand,
    size: p.displayName,
    price: dollars(p.price),
    barcode: p.sku && p.sku.length >= 8 ? p.sku : undefined,
    ingredients: p.ingredientStatement ?? null,
    allergens: p.allergenStatement ?? null,
    servings_per_pack: p.nutritionalInfo?.noServesPerPack,
    nutrition: hasNutrition ? nutrition : null,
  };
}

async function importMacros(
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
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

  const product = await getProduct(storeId, productId);
  const panel = parseNutrition(product)[basis];
  const label = [product.brand, product.name, product.displayName].filter(Boolean).join(" ");
  if (!panel || panel.calories === null) {
    return fail(
      `New World has no usable ${basis} nutrition panel for "${label}". Try another product, or enter values with ingredient_macros_set.`,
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
    source: { source: "newworld", ref: product.productId, label },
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
  if (name === "newworld_store_list" || name === "newworld_store_set") {
    const stores = (await listStores()).map((s) => ({ id: s.id, name: s.name, address: s.address }));
    if (name === "newworld_store_set") {
      const store = stores.find((s) => s.id === args["store_id"]);
      if (!store) return fail("Unknown store_id — get one from newworld_store_list");
      await setPreference(db, householdId, STORE_PREFERENCE_KEY, store.id, store.name);
      return json({ store });
    }
    const words = typeof args["query"] === "string" ? args["query"].toLowerCase().split(/\s+/) : [];
    return json({
      current_store_id: await savedStoreId(db, householdId),
      stores: stores.filter((s) => {
        const text = `${s.name} ${s.address ?? ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    });
  }

  const storeId = await savedStoreId(db, householdId);
  if (!storeId) {
    return fail("No New World store selected — ask the user where they shop, then use newworld_store_list and newworld_store_set");
  }

  if (name === "newworld_product_search") {
    const query = typeof args["query"] === "string" ? args["query"].trim() : "";
    if (query === "") return fail("query is required");
    const requested = typeof args["max_results"] === "number" ? Math.floor(args["max_results"]) : DEFAULT_RESULTS;
    const { products, totalHits } = await searchProducts(storeId, query, {
      maxResults: Math.min(Math.max(requested, 1), MAX_RESULTS),
      specialsOnly: args["specials_only"] === true,
    });
    const results = await Promise.all(
      products.map(async (p, i) => {
        const result = toSearchResult(p);
        if (args["include_nutrition"] !== true || i >= MAX_NUTRITION_LOOKUPS) return result;
        if (!PRODUCT_ID_PATTERN.test(p.productId)) return result;
        try {
          return { ...result, nutrition_per_100: parseNutrition(await getProduct(storeId, p.productId)).per_100 };
        } catch (error) {
          // One failed lookup shouldn't discard the whole search.
          return { ...result, nutrition_error: error instanceof Error ? error.message : String(error) };
        }
      }),
    );
    return json({ total_matches: totalHits, products: results });
  }

  const productId = typeof args["product_id"] === "string" ? args["product_id"] : "";
  if (!PRODUCT_ID_PATTERN.test(productId)) {
    return fail("product_id is required, in the form returned by newworld_product_search (e.g. '5223553-EA-000')");
  }
  if (name === "newworld_product_get") return json(toProductResult(await getProduct(storeId, productId)));
  if (name === "newworld_macros_import") return importMacros(args, db, householdId, storeId, productId);
  return fail(`Unknown tool: ${name}`);
}

export async function handleNewWorldTool(
  name: string,
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
): Promise<ToolResult> {
  try {
    return await dispatch(name, args, db, householdId);
  } catch (error) {
    console.error("New World tool failed", { tool: name, error });
    return fail(error instanceof Error ? error.message : String(error));
  }
}
