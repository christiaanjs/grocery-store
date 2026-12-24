import type { ToolDefinition, ToolResult } from "../../types.ts";
import {
  deleteIngredientProduct,
  getIngredientMacrosByName,
  listIngredientMacros,
  listIngredientProducts,
  loadIngredientNames,
  setIngredientProduct,
  listPreferences,
  setPreference,
  upsertIngredientMacros,
} from "../../db/queries.ts";
import { GROCERY_RANGE_SCHEMA, loadGroceryList } from "./grocery.ts";
import { estimatePurchase, parsePackSize, pieceSize, type Amount } from "../../supermarkets/pricing.ts";
import { DEFAULT_PROVIDER_ID, PROVIDERS, getProvider } from "../../supermarkets/index.ts";
import type { NutritionPanel, Pricing, ProductDetail, ProductSummary, SupermarketProvider } from "../../supermarkets/types.ts";
import type { GroceryItem, GroceryPricing, PricedGroceryItem } from "../../../types/shared.ts";

const DEFAULT_RESULTS = 10;
const MAX_RESULTS = 20;
// Nutrition needs one extra request per product, so it is limited to the top few results.
const MAX_NUTRITION_LOOKUPS = 5;
// Each priced item is one request to the chain; Workers cap requests per invocation.
const MAX_PRICE_LOOKUPS = 40;
const PRICE_LOOKUP_BATCH = 6;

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
      "Save a supermarket product's nutrition panel as the stored ingredient_macros profile for an ingredient, so food_log_add and food_log_log_meal can use it. Show the user which product you're using if the match isn't obvious. It need not be the linked product: a similar one works when that has no panel.",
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
  {
    name: "supermarket_product_link",
    description:
      "Remember which product the household buys for an ingredient, so grocery_list_price can price it. Replaces any earlier link for that ingredient. Also saves the product's nutrition if the ingredient has none.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        name: { type: "string", description: "Ingredient name exactly as used on the grocery list." },
        product_id: { type: "string", description: "Product id from supermarket_product_search." },
      },
      required: ["name", "product_id"],
    },
  },
  {
    name: "supermarket_product_unlink",
    description: "Remove the product linked to an ingredient.",
    inputSchema: {
      type: "object",
      properties: { provider: PROVIDER_SCHEMA, name: { type: "string", description: "Ingredient name." } },
      required: ["name"],
    },
  },
  {
    name: "grocery_list_price",
    description:
      "Price the grocery list using each ingredient's linked product, at today's prices including specials. Returns per-item cost, the total, and which items still need a product linked.",
    inputSchema: { type: "object", properties: { provider: PROVIDER_SCHEMA, ...GROCERY_RANGE_SCHEMA } },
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
export async function savedStore(
  db: D1Database,
  householdId: string,
  provider: SupermarketProvider,
): Promise<{ id: string; name: string | undefined } | null> {
  const [preference] = await listPreferences(db, householdId, storePreferenceKey(provider));
  if (!preference || !provider.isStoreId(preference.value)) return null;
  return { id: preference.value, name: preference.notes ?? undefined };
}

export function toPriceFields(p: Pricing) {
  return {
    price: p.price,
    regular_price: p.regularPrice,
    card_required: p.cardRequired,
    multi_buy: p.multiBuy
      ? `${p.multiBuy.quantity} for $${p.multiBuy.total.toFixed(2)}${p.multiBuy.cardRequired ? " with card" : ""}`
      : undefined,
    sold_by: p.soldBy,
  };
}

function toSearchResult(p: ProductSummary, provider: SupermarketProvider) {
  return {
    product_id: p.productId,
    url: provider.productUrl(p.productId),
    name: p.name,
    brand: p.brand,
    size: p.size,
    category: p.categories?.at(-1),
    ...toPriceFields(p),
    unit_price: p.unitPrice,
    on_special: p.onSpecial || undefined,
    available_online: p.availableOnline,
  };
}

function productLabel(p: ProductDetail): string {
  return [p.brand, p.name, p.size].filter(Boolean).join(" ");
}

function toProductResult(p: ProductDetail, provider: SupermarketProvider) {
  const hasNutrition = p.nutrition.per_100 !== null || p.nutrition.per_serving !== null;
  return {
    product_id: p.productId,
    url: provider.productUrl(p.productId),
    name: p.name,
    brand: p.brand,
    size: p.size,
    ...toPriceFields(p),
    barcode: p.barcode,
    ingredients: p.ingredients,
    allergens: p.allergens,
    servings_per_pack: p.servingsPerPack,
    nutrition: hasNutrition ? p.nutrition : null,
  };
}

async function savePanel(
  db: D1Database,
  householdId: string,
  name: string,
  provider: SupermarketProvider,
  product: ProductDetail,
  basis: "per_100" | "per_serving",
  panel: NutritionPanel & { calories: number },
) {
  return upsertIngredientMacros(db, householdId, {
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
    ...(basis === "per_serving"
      ? { portionSize: 1, portionUnit: "count" }
      : product.nutrition.per_serving
        ? { portionSize: product.nutrition.per_serving.serving_size, portionUnit: product.nutrition.per_serving.serving_unit }
        : {}),
    // One serving of a per_serving import is one piece; otherwise work the piece out from the pack.
    ...(basis === "per_serving"
      ? { unitSize: panel.serving_size, unitSizeUnit: panel.serving_unit }
      : productPiece(product)),
    source: { source: provider.id, ref: product.productId, label: productLabel(product) },
  });
}

// The size of one piece: listed for weighed goods, else read off a multipack
// ("15 x 43g", or "6pk" whose servings add up to the pack's weight).
export function productPiece(product: ProductDetail): { unitSize?: number; unitSizeUnit?: "g" | "ml" } {
  if (product.averageUnitGrams) return { unitSize: product.averageUnitGrams, unitSizeUnit: "g" };
  const pack = product.size ? parsePackSize(product.size) : null;
  if (!pack) return {};
  if (pack.pieces && (pack.kind === "g" || pack.kind === "ml")) {
    return { unitSize: Math.round((pack.value / pack.pieces) * 10) / 10, unitSizeUnit: pack.kind };
  }
  const serving = product.nutrition.per_serving;
  if (pack.kind !== "count" || pack.value < 2 || !product.servingsPerPack || !serving) return {};
  const size = Math.round(((product.servingsPerPack * serving.serving_size) / pack.value) * 10) / 10;
  return size > 0 ? { unitSize: size, unitSizeUnit: serving.serving_unit } : {};
}

// A per-ml panel on a pack sold by weight describes the made-up food, however it is labelled.
function perVolumeOfDryPack(product: ProductDetail, panel: NutritionPanel): boolean {
  return panel.serving_unit === "ml" && !!product.size && parsePackSize(product.size)?.kind === "g";
}

/** The panel an import would store, if the product has one that is safe to use. */
export function usablePanel(
  product: ProductDetail,
  basis: "per_100" | "per_serving" = "per_100",
): (NutritionPanel & { calories: number }) | null {
  const panel = product.nutrition[basis];
  if (!panel || panel.calories === null || panel.preparation === "prepared") return null;
  if (perVolumeOfDryPack(product, panel)) return null;
  return { ...panel, calories: panel.calories };
}

export const addNutritionHint = (name: string) =>
  `Add it with ingredient_macros_set (name "${name}", e.g. from a reference value the user agrees to), or copy a similar packaged product's panel with supermarket_macros_import.`;

// Linking a product also fills in missing nutrition, and never replaces any.
async function fillNutrition(
  db: D1Database,
  householdId: string,
  name: string,
  provider: SupermarketProvider,
  product: ProductDetail,
): Promise<"imported" | "kept existing" | "not on this product"> {
  if (await getIngredientMacrosByName(db, householdId, name)) return "kept existing";
  const panel = usablePanel(product);
  if (!panel) return "not on this product";
  await savePanel(db, householdId, name, provider, product, "per_100", panel);
  return "imported";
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
  const label = productLabel(product);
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

  if (perVolumeOfDryPack(product, panel)) {
    return fail(
      `The panel for "${label}" is per 100 ml but the pack is sold by weight, so it describes the made-up food rather than what's in the pack. Enter values with ingredient_macros_set instead.`,
    );
  }

  const macros = await savePanel(db, householdId, name, provider, product, basis, { ...panel, calories: panel.calories });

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
    unit_size: macros.unit_size,
    unit_size_unit: macros.unit_size_unit,
    portion_size: macros.portion_size,
    portion_unit: macros.portion_unit,
  });
}

async function priceItem(
  item: Pick<GroceryItem, "quantity" | "unit">,
  link: { product_id: string; label: string },
  provider: SupermarketProvider,
  storeId: string,
  piece: Amount | undefined,
): Promise<Partial<PricedGroceryItem> & { failed?: true }> {
  const linked = { product_id: link.product_id, label: link.label, url: provider.productUrl(link.product_id) };
  try {
    const product = await provider.getProduct(storeId, link.product_id);
    return {
      product: { ...linked, size: product.size },
      ...toPriceFields(product),
      ...estimatePurchase(item, product, piece),
    };
  } catch (error) {
    console.error("Price lookup failed", { productId: link.product_id, error });
    return { product: linked, note: "Couldn't get a price at this store", failed: true };
  }
}

async function priceGroceryList(
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
  provider: SupermarketProvider,
  store: { id: string; name: string | undefined },
): Promise<ToolResult> {
  const [list, links, names, profiles] = await Promise.all([
    loadGroceryList(args, db, householdId),
    listIngredientProducts(db, householdId, provider.id),
    loadIngredientNames(db, householdId),
    listIngredientMacros(db, householdId),
  ]);
  const items: PricedGroceryItem[] = list.map(({ name, quantity, unit, have }) => ({ name, quantity, unit, have }));

  const linkFor = new Map(
    items.flatMap((item) => {
      const link = names.pick(item.name, links, (l) => l.name);
      return link ? [[item, link] as const] : [];
    }),
  );
  const linked = [...linkFor.keys()];
  for (const item of linked.slice(MAX_PRICE_LOOKUPS)) {
    const link = linkFor.get(item)!;
    item.product = { product_id: link.product_id, label: link.label, url: provider.productUrl(link.product_id) };
    item.note = "Not priced — too many items at once";
  }
  const lookups = linked.slice(0, MAX_PRICE_LOOKUPS);
  // A whole batch failing means the chain isn't answering: waiting out the rest would
  // only run past the caller's time limit.
  let down = false;
  for (let i = 0; i < lookups.length; i += PRICE_LOOKUP_BATCH) {
    if (down) {
      for (const item of lookups.slice(i)) {
        const link = linkFor.get(item)!;
        item.product = { product_id: link.product_id, label: link.label, url: provider.productUrl(link.product_id) };
        item.note = "Couldn't get a price at this store";
      }
      break;
    }
    const failures = await Promise.all(
      lookups.slice(i, i + PRICE_LOOKUP_BATCH).map(async (item) => {
        const { failed, ...priced } = await priceItem(
          item,
          linkFor.get(item)!,
          provider,
          store.id,
          pieceSize(names.pick(item.name, profiles, (p) => p.name)),
        );
        Object.assign(item, priced);
        return failed === true;
      }),
    );
    down = failures.length === PRICE_LOOKUP_BATCH && failures.every(Boolean);
  }

  const costs = items.flatMap((item) => (item.cost === undefined ? [] : [item.cost]));
  const result: GroceryPricing = {
    store: store.name,
    items,
    total: Math.round(costs.reduce((sum, cost) => sum + cost, 0) * 100) / 100,
    priced: costs.length,
  };
  return json(result);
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

  if (name === "supermarket_product_unlink") {
    if (typeof args["name"] !== "string") return fail("name is required");
    return json({ removed: await deleteIngredientProduct(db, householdId, provider.id, args["name"].trim()) });
  }

  const store = await savedStore(db, householdId, provider);
  if (!store) {
    return fail(
      `No ${provider.name} store selected — ask the user where they shop, then use supermarket_store_list and supermarket_store_set (or they can choose it in the web app under Integrations)`,
    );
  }
  const storeId = store.id;

  if (name === "grocery_list_price") return priceGroceryList(args, db, householdId, provider, store);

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
        const result = toSearchResult(p, provider);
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
  if (name === "supermarket_product_link") {
    const ingredient = typeof args["name"] === "string" ? args["name"].trim() : "";
    if (ingredient === "") return fail("name is required");
    const product = await provider.getProduct(storeId, productId);
    const link = { name: ingredient, provider: provider.id, productId: product.productId, label: productLabel(product) };
    await setIngredientProduct(db, householdId, link);
    const nutrition = await fillNutrition(db, householdId, ingredient, provider, product);
    return json({
      name: link.name,
      product_id: link.productId,
      label: link.label,
      nutrition,
      ...(nutrition === "not on this product" ? { add_nutrition: addNutritionHint(ingredient) } : {}),
    });
  }
  if (name === "supermarket_product_get") return json(toProductResult(await provider.getProduct(storeId, productId), provider));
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
