import { SELF, env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const STORE_ID = "60928d93-06fa-4d8f-92a6-8c359e7e846d";

function nutrient(type: string, qty: number, uom: string, extra: Record<string, unknown> = {}) {
  return {
    nutrientType: type,
    qtyContained: qty,
    nutrientUom: uom,
    nutrientBasisQty: 100,
    nutrientBasisQtyUom: "GRM",
    nutrientBasisQuantityType: "BY_MEASURE",
    preparationState: "UNPREPARED",
    ...extra,
  };
}

const perServing = { nutrientBasisQty: 160, nutrientBasisQuantityType: "BY_SERVING" };

const PRODUCTS: Record<string, unknown> = {
  "5000002-EA-000": {
    productId: "5000002-EA-000",
    name: "Tortillas",
    displayName: "6pk",
    nutritionalInfo: {
      noServesPerPack: 3,
      nutrients: [
        nutrient("ENER-", 1200, "KJO"),
        nutrient("ENER-", 1008, "KJO", { nutrientBasisQty: 84, nutrientBasisQuantityType: "BY_SERVING" }),
      ],
    },
  },
  "5000003-EA-000": {
    productId: "5000003-EA-000",
    name: "Wraps",
    displayName: "15 x 43g",
    nutritionalInfo: { nutrients: [nutrient("ENER-", 1200, "KJO")] },
  },
  "5000004-EA-000": {
    productId: "5000004-EA-000",
    name: "Stock Powder",
    displayName: "150g",
    nutritionalInfo: { nutrients: [nutrient("ENER-", 30, "KJO", { nutrientBasisQtyUom: "MLT" })] },
  },
  "5223553-EA-000": {
    productId: "5223553-EA-000",
    name: "Greek Yoghurt",
    brand: "Meadow Fresh",
    displayName: "800g",
    sku: "9415522002738",
    price: 969,
    saleType: "UNITS",
    // The detail endpoint's shape: `promotions` is a summary, the terms are in `promotionList`.
    promotions: { decals: ["5000"] },
    promotionList: [
      {
        rewardType: "NEW_PRICE",
        cardDependencyFlag: true,
        promotionRewards: [{ rewardValue: 750, promotionConditions: [{ thresholdQuantity: 1 }] }],
      },
    ],
    ingredientStatement: "Low Fat Milk, Live Cultures (Milk)",
    allergenStatement: "Contains Milk",
    nutritionalInfo: {
      noServesPerPack: 5,
      nutrients: [
        nutrient("ENER-", 310, "KJO"),
        nutrient("PRO-", 9.5, "GRM"),
        nutrient("NA", 35, "MGM"),
        nutrient("ENER-", 500, "KJO", perServing),
      ],
    },
  },
  "5039956-EA-000": { productId: "5039956-EA-000", name: "Broccoli", displayName: "ea", sku: "4060", price: 299 },
  "5000001-EA-000": {
    productId: "5000001-EA-000",
    name: "Stock Pot",
    nutritionalInfo: { nutrients: [nutrient("ENER-", 20, "KJO", { preparationState: "PREPARED" })] },
  },
};

let outage = false;
let outageCalls = 0;
let batchCalls = 0;

// The batch lookup answers in the search shape.
function batchProduct(id: string) {
  if (id.startsWith("90") || id.startsWith("91")) {
    return { productId: id, name: "Outage item", displayName: "ea", singlePrice: { price: 100 } };
  }
  const p = PRODUCTS[id] as
    | { price?: number; promotionList?: { rewardType: string; cardDependencyFlag?: boolean; promotionRewards: { rewardValue: number }[] }[] }
    | undefined;
  if (!p) return undefined;
  return {
    ...p,
    singlePrice: { price: p.price },
    promotions: (p.promotionList ?? []).map((promo) => ({ ...promo, rewardValue: promo.promotionRewards[0]!.rewardValue })),
  };
}

beforeAll(() => {
  // Writing a meal embeds it, and these bindings have no local implementation.
  vi.spyOn(env.AI!, "run").mockResolvedValue({ shape: [1, 768], data: [new Array(768).fill(0)] } as never);
  vi.spyOn(env.MEAL_EMBEDDINGS!, "upsert").mockResolvedValue({ mutationId: "mock" } as never);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/api/user/get-current-user")) {
      return Response.json({ access_token: "guest", expires_time: new Date(Date.now() + 1_800_000).toISOString() });
    }
    if (url.endsWith("/v1/edge/store")) {
      return Response.json({ stores: [{ id: STORE_ID, name: "New World Metro", address: "Auckland" }] });
    }
    if (url.endsWith("/search/paginated/products")) {
      return Response.json({
        totalHits: 1,
        products: [{ productId: "5223553-EA-000", name: "Greek Yoghurt", singlePrice: { price: 969 } }],
      });
    }
    if (url.endsWith("/decorateProducts")) {
      batchCalls++;
      const { productIds } = JSON.parse(String(init?.body)) as { productIds: string[] };
      if (outage && productIds.some((id) => id.startsWith("90") || id.startsWith("91"))) {
        outageCalls++;
        return new Response("unavailable", { status: 503 });
      }
      return Response.json({ products: productIds.flatMap((id) => batchProduct(id) ?? []) });
    }
    const productId = url.split("/product/")[1] ?? "";
    if (productId.startsWith("90") || productId.startsWith("91")) {
      if (outage) {
        outageCalls++;
        return new Response("unavailable", { status: 503 });
      }
      return Response.json({ productId, name: "Outage item", displayName: "ea", price: 100 });
    }
    const product = PRODUCTS[productId];
    return product ? Response.json(product) : new Response("not found", { status: 404 });
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

async function call(tool: string, args: Record<string, unknown> = {}) {
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dev-Token": "test-token" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
  });
  const body = (await res.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
  return { text: body.result.content[0]!.text, isError: body.result.isError === true };
}

async function data<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await call(tool, args);
  expect(result.isError, result.text).toBe(false);
  return JSON.parse(result.text) as T;
}

describe("supermarket tools", () => {
  it("asks for a store before searching", async () => {
    const result = await call("supermarket_product_search", { query: "yoghurt" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("supermarket_store_set");
  });

  it("rejects an unregistered provider", async () => {
    const result = await call("supermarket_store_list", { provider: "countdown" });
    expect(result).toMatchObject({ isError: true, text: "Unknown provider — use one of: newworld" });
  });

  it("rejects an unknown store and saves a known one", async () => {
    expect((await call("supermarket_store_set", { store_id: "nope" })).isError).toBe(true);
    await data("supermarket_store_set", { store_id: STORE_ID });
    const list = await data<{ current_store_id: string }>("supermarket_store_list", { query: "metro  Auckland" });
    expect(list.current_store_id).toBe(STORE_ID);
    expect(list).toMatchObject({ stores: [{ id: STORE_ID }] });
  });

  it("searches with prices and nutrition per 100g", async () => {
    const result = await data<{ store: string; products: Array<Record<string, unknown>> }>("supermarket_product_search", {
      query: "yoghurt",
      include_nutrition: true,
    });
    expect(result.store).toBe("New World Metro");
    expect(result.products[0]).toMatchObject({
      price: 9.69,
      nutrition_per_100: { calories: 74.1, protein_g: 9.5, sodium_mg: 35, fat_g: null },
    });
  });

  it("returns ingredients and allergens, and null nutrition for fresh produce", async () => {
    expect(await data("supermarket_product_get", { product_id: "5223553-EA-000" })).toMatchObject({
      barcode: "9415522002738",
      ingredients: "Low Fat Milk, Live Cultures (Milk)",
      allergens: "Contains Milk",
    });
    expect(await data("supermarket_product_get", { product_id: "5039956-EA-000" })).toMatchObject({ nutrition: null });
  });

  it("imports a profile that food_log_add then uses", async () => {
    await data("supermarket_macros_import", { product_id: "5223553-EA-000", name: "greek yoghurt" });
    const log = await data<{ totals: { calories: number; protein_g: number } }>("food_log_add", {
      date: "2026-05-07",
      entries: [{ name: "greek yoghurt", quantity: 200, unit: "g" }],
    });
    expect(log.totals.calories).toBeCloseTo(148.2);
    expect(log.totals.protein_g).toBeCloseTo(19);
  });

  it("only replaces a profile when asked, and manual edits drop the provenance", async () => {
    const args = { product_id: "5223553-EA-000", name: "Greek Yoghurt", basis: "per_serving" };
    expect((await call("supermarket_macros_import", args)).text).toContain("overwrite");
    expect(await data("supermarket_macros_import", { ...args, overwrite: true })).toMatchObject({
      serving_size: 1,
      serving_unit: "count",
      calories: 119.5,
      protein_g: null,
      source: "newworld",
      unit_size: 160,
      unit_size_unit: "g",
    });
    const manual = await data<Record<string, unknown>>("ingredient_macros_set", { name: "greek yoghurt", calories: 80 });
    expect(manual["source"]).toBeUndefined();
  });

  it("refuses to import a missing or prepared-only panel", async () => {
    expect((await call("supermarket_macros_import", { product_id: "5039956-EA-000", name: "broccoli" })).text).toContain(
      "no usable",
    );
    expect((await call("supermarket_macros_import", { product_id: "5000001-EA-000", name: "stock" })).text).toContain(
      "prepared",
    );
  });

  it("takes the size of one piece from a multipack", async () => {
    expect(await data("supermarket_macros_import", { name: "tortillas six", product_id: "5000002-EA-000" })).toMatchObject({
      unit_size: 42,
      unit_size_unit: "g",
    });
    expect(await data("supermarket_macros_import", { name: "wraps", product_id: "5000003-EA-000" })).toMatchObject({
      unit_size: 43,
      unit_size_unit: "g",
    });
  });

  it("refuses a per-ml panel on a pack sold by weight", async () => {
    const result = await call("supermarket_macros_import", { name: "stock powder", product_id: "5000004-EA-000" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("sold by weight");
  });

  it("prices a whole list in one request unless PRICE_BATCH_LOOKUP is false", async () => {
    const date = "2027-05-03";
    const names = Array.from({ length: 13 }, (_, i) => `batched ${i}`);
    for (const [i, name] of names.entries()) {
      await data("supermarket_product_link", { name, product_id: `91${String(i + 100).padStart(5, "0")}-EA-000` });
    }
    await data("meal_plan_set", { meals: [{ date, name: "batch", ingredients: names.map((name) => ({ name })) }] });
    await env.DB.exec("DELETE FROM product_cache");
    batchCalls = 0;
    const list = await data<{ priced: number }>("grocery_list_price", {
      date_from: date,
      date_to: date,
      include_keep_in_stock: false,
    });
    expect(list.priced).toBe(13);
    expect(batchCalls).toBe(1);
  });

  it("stops asking for prices once a whole batch of single requests fails", async () => {
    env.PRICE_BATCH_LOOKUP = "false";
    const date = "2027-05-01";
    const names = Array.from({ length: 13 }, (_, i) => `outage ${i}`);
    for (const [i, name] of names.entries()) {
      await data("supermarket_product_link", { name, product_id: `9${String(i).padStart(6, "0")}-EA-000` });
    }
    await data("meal_plan_set", { meals: [{ date, name: "all of them", ingredients: names.map((name) => ({ name })) }] });
    await env.DB.exec("DELETE FROM product_cache");
    outage = true;
    const list = await data<{ priced: number; items: { note?: string }[] }>("grocery_list_price", {
      date_from: date,
      date_to: date,
      include_keep_in_stock: false,
    });
    expect(outageCalls).toBe(6);
    expect(list.priced).toBe(0);
    expect(list.items.every((i) => i.note === "Couldn't get a price at this store")).toBe(true);
    outageCalls = 0;
    await data("meal_plan_evaluate", { date_from: date, date_to: date });
    expect(outageCalls).toBe(6);
    outage = false;
    env.PRICE_BATCH_LOOKUP = "true";
  });

  it("reuses a price for a day, then shows it dated while fetching a new one", async () => {
    const date = "2027-05-02";
    const productId = "9100000-EA-000";
    await data("supermarket_product_link", { name: "cached thing", product_id: productId });
    await data("meal_plan_set", { meals: [{ date, name: "cache", ingredients: [{ name: "cached thing" }] }] });
    type List = { items: { cost?: number; price_as_of?: string; note?: string }[] };
    const price = async () =>
      (await data<List>("grocery_list_price", { date_from: date, date_to: date, include_keep_in_stock: false })).items[0]!;
    const age = (days: number) =>
      env.DB.prepare("UPDATE product_cache SET fetched_at = ? WHERE product_id = ?")
        .bind(Date.now() - days * 86_400_000, productId)
        .run();
    const fetchedAt = async () =>
      (await env.DB.prepare("SELECT fetched_at FROM product_cache WHERE product_id = ?").bind(productId).first<{ fetched_at: number }>())!
        .fetched_at;

    // Fresh: the chain isn't asked, so it being down doesn't matter.
    outage = true;
    outageCalls = 0;
    expect(await price()).toMatchObject({ cost: 1 });
    expect((await price()).price_as_of).toBeUndefined();
    expect(outageCalls).toBe(0);

    // A few days old, chain down: the old price, dated.
    await age(3);
    expect(await price()).toMatchObject({ cost: 1, price_as_of: expect.any(String) });
    await vi.waitFor(() => expect(outageCalls).toBeGreaterThan(0));

    // Chain back: the old price is served once more and replaced behind the response.
    outage = false;
    await age(3);
    expect((await price()).price_as_of).toBeDefined();
    await vi.waitFor(async () => expect(await fetchedAt()).toBeGreaterThan(Date.now() - 60_000));
    expect((await price()).price_as_of).toBeUndefined();

    // Too old to show.
    outage = true;
    await age(8);
    expect(await price()).toMatchObject({ note: "Couldn't get a price at this store" });
    outage = false;
  });

  it("validates product ids and reports API failures as tool errors", async () => {
    expect((await call("supermarket_product_get", { product_id: "../store" })).isError).toBe(true);
    const missing = await call("supermarket_product_get", { product_id: "999-EA-000" });
    expect(missing).toMatchObject({ isError: true, text: "New World API request failed (HTTP 404)" });
  });

  it("prices the grocery list from linked products, at the current special", async () => {
    await data("meal_plan_set", {
      meals: [
        {
          date: "2026-05-07",
          name: "Breakfast",
          ingredients: [{ name: "Greek yoghurt", quantity: 1, unit: "kg" }, { name: "honey" }],
        },
      ],
    });
    await data("supermarket_product_link", { name: "greek yoghurt", product_id: "5223553-EA-000" });
    const range = { date_from: "2026-05-07", date_to: "2026-05-07" };
    const priced = await data<{ items: Array<Record<string, unknown>>; total: number; priced: number }>(
      "grocery_list_price",
      range,
    );
    expect(priced).toMatchObject({ total: 15, priced: 1 });
    expect(priced.items.find((i) => i["name"] === "Greek yoghurt")?.["product"]).toMatchObject({
      url: "https://www.newworld.co.nz/shop/product/5223553_ea_000nw",
    });
    expect(priced.items.find((i) => i["name"] === "Greek yoghurt")).toMatchObject({
      packs: 2,
      price: 7.5,
      regular_price: 9.69,
      card_required: true,
      cost: 15,
    });
    expect(priced.items.find((i) => i["name"] === "honey")).not.toHaveProperty("product");

    await data("supermarket_product_unlink", { name: "GREEK YOGHURT" });
    expect(await data("grocery_list_price", range)).toMatchObject({ total: 0, priced: 0 });
  });

  it("logs a piece-based profile by count or by weight", async () => {
    await data("ingredient_macros_set", {
      name: "gap egg", calories: 65, serving_size: 1, serving_unit: "count", unit_size: 46, protein_g: 6,
    });
    await data("ingredient_macros_set", { name: "gap oats", calories: 400, unit_size: 40 });
    const logged = await data<{ entries: Array<{ name: string; calories: number }> }>("food_log_add", {
      date: "2026-05-08",
      entries: [
        { name: "gap egg", quantity: 92, unit: "g" },
        { name: "gap oats", quantity: 2 },
      ],
    });
    expect(logged.entries.map((e) => e.calories)).toEqual([130, 320]);
  });

  it("keeps partial and unknown values visible when the log is read back", async () => {
    await data("ingredient_macros_set", { name: "gap milk", calories: 60, serving_unit: "ml", protein_g: 3 });
    await data("ingredient_macros_set", { name: "gap coffee", calories: 2 });
    await data("meal_plan_set", {
      meals: [{
        date: "2026-05-09",
        name: "Gap flat white",
        ingredients: [
          { name: "gap milk", quantity: 200, unit: "ml" },
          { name: "gap coffee", quantity: 10, unit: "g" },
          { name: "gap banana", quantity: 1 },
          { name: "gap milk" },
        ],
      }],
    });
    await data("food_log_log_meal", { date: "2026-05-09" });
    const day = await data<{ entries: Array<Record<string, unknown>>; incomplete: Record<string, string[]> }>(
      "food_log_get",
      { date: "2026-05-09" },
    );
    expect(day.entries[0]).toMatchObject({
      missing_ingredients: ["gap banana", "gap milk (no quantity)"],
      partial_fields: ["protein_g"],
    });
    expect(day.incomplete["calories"]).toEqual(["Gap flat white"]);
    expect(day.incomplete["carbs_g"]).toEqual(["Gap flat white"]);
  });

  it("evaluates a draft plan against targets and a budget without saving it", async () => {
    await data("plan_targets_set", {
      per_day: { calories: { min: 100, max: 2000 }, protein_g: { min: 500 } },
      budget_per_week: 10,
    });
    await data("ingredient_macros_set", { name: "plan yoghurt", calories: 100, protein_g: 10 });
    await data("supermarket_product_link", { name: "plan yoghurt", product_id: "5223553-EA-000" });
    const yoghurt = { name: "plan yoghurt", quantity: 1200, unit: "g" };
    const draft = {
      servings: 2,
      meals: [
        { date: "2031-03-01", name: "Bowls", ingredients: [yoghurt] },
        { date: "2031-03-02", name: "Mystery", ingredients: [{ name: "plan unknown", quantity: 1 }] },
      ],
    };
    const result = await data<{
      days: Array<Record<string, unknown>>;
      meals: Array<Record<string, unknown>>;
      shopping: Record<string, unknown>;
      to_link: string[];
    }>("meal_plan_evaluate", draft);

    // 1200 g across two people; fibre and the rest have no value so stay incomplete.
    expect(result.days[0]).toMatchObject({
      per_person: { calories: 600, protein_g: 60 },
      against_targets: { calories: "within", protein_g: "below" },
    });
    // Nothing is known about the second day, so neither target can be judged.
    expect(result.days[1]).toMatchObject({ against_targets: { calories: "unknown", protein_g: "unknown" } });
    // Uses 1.5 of an 800 g tub at $7.50; two tubs have to be bought.
    expect(result.meals[0]).toMatchObject({ ingredient_cost: 11.25, not_costed: [] });
    expect(result.shopping).toMatchObject({ total: 15, budget: 10, against_budget: "over", unpriced: ["plan unknown"] });
    expect(result.to_link).toEqual(["plan unknown"]);
    expect(await data("meal_plan_get", { date: "2031-03-01" })).toEqual([]);
  });

  it("leaves out costs when they aren't wanted", async () => {
    const result = await data<{ days: unknown[]; shopping: Record<string, unknown> }>("meal_plan_evaluate", {
      costs: false,
      meals: [{ date: "2031-03-03", name: "Bowls", ingredients: [{ name: "plan yoghurt", quantity: 100, unit: "g" }] }],
    });
    expect(result.days).toHaveLength(1);
    expect(result.shopping).toEqual({ unavailable: "Costs were not requested" });
  });

  it("rejects targets it can't use", async () => {
    expect((await call("plan_targets_set", { per_day: { sugar: { max: 1 } } })).isError).toBe(true);
    expect((await call("plan_targets_set", { per_day: { calories: { min: 2, max: 1 } } })).isError).toBe(true);
  });

  it("treats merged names as one ingredient everywhere, and can undo it", async () => {
    await data("pantry_update", { name: "Alias Yoghurt", in_stock: false });
    await data("meal_plan_set", {
      meals: [{
        date: "2031-04-01",
        name: "Two spellings",
        ingredients: [
          { name: "alias yogurt", quantity: 400, unit: "g" },
          { name: "Alias Yoghurt", quantity: 400, unit: "g" },
        ],
      }],
    });
    const linked = await data<{ nutrition: string }>("supermarket_product_link", {
      name: "alias yogurt",
      product_id: "5223553-EA-000",
    });
    expect(linked.nutrition).toBe("imported");

    const listed = await data<{ possible_duplicates: string[][] }>("ingredient_list", {});
    expect(listed.possible_duplicates).toContainEqual(["Alias Yoghurt", "alias yogurt"]);

    await data("ingredient_merge", { name: "Alias Yoghurt", aliases: ["alias yogurt"] });
    const merged = await data("ingredient_get", { name: "ALIAS YOGURT" });
    expect(merged).toMatchObject({
      name: "Alias Yoghurt",
      aliases: ["alias yogurt"],
      pantry: [{ name: "Alias Yoghurt", in_stock: false }],
      product: { product_id: "5223553-EA-000", price: 7.5 },
    });
    expect((merged as { nutrition: { source_ref: string } }).nutrition.source_ref).toBe("5223553-EA-000");

    const range = { date_from: "2031-04-01", date_to: "2031-04-01", include_keep_in_stock: false };
    const priced = await data<{ items: unknown[]; total: number }>("grocery_list_price", range);
    expect(priced.items).toMatchObject([{ name: "Alias Yoghurt", quantity: 800, cost: 7.5 }]);

    // Writing under the other name updates the same pantry item.
    await data("pantry_update", { name: "alias yogurt", in_stock: true });
    expect(await data("grocery_list", range)).toEqual([]);

    await data("ingredient_unmerge", { aliases: ["alias yogurt"] });
    expect(await data("ingredient_get", { name: "Alias Yoghurt" })).toMatchObject({ nutrition: null, product: null });
  });

  it("keeps nutrition with a renamed pantry item", async () => {
    await data("pantry_update", { name: "rename me" });
    await data("ingredient_macros_set", { name: "rename me", calories: 10 });
    await data("pantry_rename", { name: "rename me", new_name: "renamed" });
    expect(await data("ingredient_get", { name: "renamed" })).toMatchObject({
      pantry: [{ name: "renamed" }],
      nutrition: { calories: 10 },
    });
    await data("pantry_update", { name: "taken" });
    expect((await call("pantry_rename", { name: "renamed", new_name: "taken" })).isError).toBe(true);
  });

  it("imports the pack's serving size, lets it be edited, and logs it by default", async () => {
    const imported = await data("supermarket_macros_import", { name: "portion yoghurt", product_id: "5223553-EA-000" });
    expect(imported).toMatchObject({ serving_size: 100, portion_size: 160, portion_unit: "g" });

    const edited = await data("ingredient_macros_set", {
      name: "portion yoghurt",
      calories: (imported as { calories: number }).calories,
      portion_size: 200,
    });
    expect(edited).toMatchObject({ portion_size: 200, source_ref: "5223553-EA-000" });

    await data("ingredient_macros_set", { name: "portion yoghurt", calories: 100, portion_size: 50 });
    const logged = await data("food_log_add", { date: "2026-05-10", entries: [{ name: "portion yoghurt" }] });
    expect(logged).toMatchObject({ entries: [{ quantity: 50, unit: "g", calories: 50 }] });

    const bad = await call("ingredient_macros_set", {
      name: "portion yoghurt", calories: 100, portion_size: 1, portion_unit: "cup",
    });
    expect(bad.isError).toBe(true);
  });

  it("says how to add nutrition when the linked product has none, and accepts it", async () => {
    const linked = await data("supermarket_product_link", { name: "bare broccoli", product_id: "5039956-EA-000" });
    expect(linked).toMatchObject({ nutrition: "not on this product" });
    expect((linked as { add_nutrition: string }).add_nutrition).toContain("ingredient_macros_set");
    expect(await data("ingredient_get", { name: "bare broccoli" })).toMatchObject({
      product: { has_nutrition: false },
      nutrition: null,
    });

    await data("ingredient_macros_set", { name: "bare broccoli", calories: 34 });
    const after = await data("ingredient_get", { name: "bare broccoli" });
    expect(after).toMatchObject({ nutrition: { calories: 34 }, product: { product_id: "5039956-EA-000" } });
    expect(after).not.toHaveProperty("nutrition_note");
  });
});
