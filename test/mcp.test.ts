import { SELF, env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi, beforeAll } from "vitest";

// Mock AI and Vectorize bindings so tests run without remote Cloudflare connections.
// vi.spyOn adds `run`/`upsert`/etc. as own properties on the Proxy target, bypassing
// the workerd stub's throwing get trap for remote-only bindings.
beforeAll(() => {
  if (env.AI) {
    vi.spyOn(env.AI, "run").mockResolvedValue({ shape: [1, 768], data: [new Array(768).fill(0)] } as never);
  }
  if (env.MEAL_EMBEDDINGS) {
    vi.spyOn(env.MEAL_EMBEDDINGS, "upsert").mockResolvedValue({ mutationId: "mock" } as never);
    vi.spyOn(env.MEAL_EMBEDDINGS, "deleteByIds").mockResolvedValue({ mutationId: "mock" } as never);
    vi.spyOn(env.MEAL_EMBEDDINGS, "query").mockResolvedValue({ count: 0, matches: [] } as never);
  }
});
import app from "../src/index.ts";
import type { Env } from "../src/types.ts";

const TOKEN = "test-token";

async function mcp(id: number, method: string, params?: unknown) {
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dev-Token": TOKEN },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }),
  });
  return res.json() as Promise<{
    jsonrpc: string;
    id: number;
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
  }>;
}

async function call(id: number, tool: string, args: Record<string, unknown> = {}) {
  return mcp(id, "tools/call", { name: tool, arguments: args });
}

async function resultText(id: number, tool: string, args?: Record<string, unknown>) {
  const res = await call(id, tool, args);
  const content = res.result?.["content"] as Array<{ type: string; text: string }> | undefined;
  return content?.[0]?.text ?? "";
}

// ── Auth ──────────────────────────────────────────────────────────────────

describe("auth", () => {
  it("returns 401 without token", async () => {
    const res = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 for unknown paths", async () => {
    const res = await SELF.fetch("http://localhost/unknown");
    expect(res.status).toBe(404);
  });

  it("MCP endpoint still responds when ENABLE_OAUTH=false", async () => {
    const testEnv = { ...env, ENABLE_OAUTH: "false" } as unknown as Env;
    const req = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dev-Token": TOKEN },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const ctx = createExecutionContext();
    const res = await app.fetch(req, testEnv, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
  });
});

// ── Initialize ────────────────────────────────────────────────────────────

describe("initialize", () => {
  it("returns server info and protocol version", async () => {
    const res = await mcp(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(res.result?.["serverInfo"]).toMatchObject({ name: "grocery-store" });
    expect(res.result?.["protocolVersion"]).toBe("2024-11-05");
    expect(res.result?.["capabilities"]).toMatchObject({ tools: {} });
  });
});

// ── Tools list ────────────────────────────────────────────────────────────

describe("tools/list", () => {
  it("returns all tools", async () => {
    const res = await mcp(2, "tools/list");
    const names = (res.result?.["tools"] as Array<{ name: string }>).map((t) => t.name);
    expect(names).toEqual([
      "pantry_list",
      "pantry_update",
      "pantry_mark_out",
      "pantry_rename",
      "pantry_delete",
      "pantry_bulk_update",
      "pantry_list_categories",
      "meal_plan_get",
      "meal_plan_set",
      "meal_plan_delete",
      "meal_plan_move",
      "preferences_list",
      "preferences_set",
      "preferences_delete",
      "meal_feedback_set",
      "meal_feedback_get",
      "meal_search",
      "meal_plan_suggest",
      "grocery_list",
      "ingredient_macros_set",
      "ingredient_macros_list",
      "ingredient_macros_delete",
      "food_log_add",
      "food_log_get",
      "food_log_delete",
      "food_log_log_meal",
      "supermarket_store_list",
      "supermarket_store_set",
      "supermarket_product_search",
      "supermarket_product_get",
      "supermarket_macros_import",
      "supermarket_product_link",
      "supermarket_product_unlink",
      "grocery_list_price",
      "plan_targets_set",
      "meal_plan_evaluate",
      "ingredient_list",
      "ingredient_get",
      "ingredient_merge",
      "ingredient_unmerge",
      "activity_get",
      "activity_log",
      "activity_delete",
      "activity_settings_set",
    ]);
  });

  it("returns error for unknown method", async () => {
    const res = await mcp(3, "unknown/method");
    expect(res.error?.code).toBe(-32601);
  });
});

// ── Pantry ────────────────────────────────────────────────────────────────

describe("pantry", () => {
  it("lists empty pantry on first call", async () => {
    const text = await resultText(10, "pantry_list");
    expect(JSON.parse(text)).toEqual([]);
  });

  it("creates an item via pantry_update", async () => {
    const text = await resultText(11, "pantry_update", {
      name: "eggs",
      category: "dairy",
      quantity: 12,
      unit: "count",
    });
    const item = JSON.parse(text) as Record<string, unknown>;
    expect(item["name"]).toBe("eggs");
    expect(item["category"]).toBe("dairy");
    expect(item["quantity"]).toBe(12);
    expect(item["in_stock"]).toBe(1);
  });

  it("lists the created item", async () => {
    const text = await resultText(12, "pantry_list");
    const items = JSON.parse(text) as Array<{ name: string }>;
    expect(items.some((i) => i.name === "eggs")).toBe(true);
  });

  it("bulk-adds items", async () => {
    const text = await resultText(13, "pantry_bulk_update", {
      items: [
        { name: "milk", category: "dairy", quantity: 2, unit: "L" },
        { name: "olive oil", category: "pantry", quantity: 500, unit: "ml" },
      ],
    });
    const items = JSON.parse(text) as Array<{ name: string }>;
    expect(items.map((i) => i.name).sort()).toEqual(["milk", "olive oil"]);
  });

  it("filters by category", async () => {
    const text = await resultText(14, "pantry_list", { category: "pantry" });
    const items = JSON.parse(text) as Array<{ name: string }>;
    expect(items.every((i) => i.name === "olive oil")).toBe(true);
  });

  it("marks an item as out of stock", async () => {
    const text = await resultText(15, "pantry_mark_out", { names: ["milk"] });
    expect(JSON.parse(text)).toEqual({ marked_out: 1 });
  });

  it("filters to only out-of-stock items", async () => {
    const text = await resultText(16, "pantry_list", { in_stock: false });
    const items = JSON.parse(text) as Array<{ name: string; in_stock: number }>;
    expect(items.length).toBe(1);
    expect(items[0]?.name).toBe("milk");
    expect(items[0]?.in_stock).toBe(0);
  });

  it("returns error when pantry_update called without name", async () => {
    const res = await call(17, "pantry_update", { quantity: 5 });
    const content = res.result?.["content"] as Array<{ type: string; text: string }>;
    expect(res.result?.["isError"]).toBe(true);
    expect(content?.[0]?.text).toContain("name is required");
  });

  it("persists keep_in_stock when set to true", async () => {
    const text = await resultText(18, "pantry_update", { name: "eggs", keep_in_stock: true });
    const item = JSON.parse(text) as Record<string, unknown>;
    expect(item["keep_in_stock"]).toBe(1);
    const listText = await resultText(181, "pantry_list");
    const listed = (JSON.parse(listText) as Array<Record<string, unknown>>).find(i => i["name"] === "eggs");
    expect(listed?.["keep_in_stock"]).toBe(1);
  });

  it("clears keep_in_stock when set to false", async () => {
    const text = await resultText(19, "pantry_update", { name: "eggs", keep_in_stock: false });
    const item = JSON.parse(text) as Record<string, unknown>;
    expect(item["keep_in_stock"]).toBe(0);
  });

  it("pantry_list_categories returns distinct sorted categories, excluding nulls", async () => {
    // salt has no category — should not appear in the list
    await resultText(191, "pantry_update", { name: "salt" });
    const text = await resultText(192, "pantry_list_categories");
    const cats = JSON.parse(text) as string[];
    // eggs + milk → dairy, olive oil → pantry; salt has no category
    expect(cats).toEqual(["dairy", "pantry"]);
  });
});

// ── Meal plans ────────────────────────────────────────────────────────────

describe("meal plans", () => {
  const WEEK = "2026-05-04"; // Monday
  const MON = "2026-05-04";
  const TUE = "2026-05-05";
  const WED = "2026-05-06";
  const THU = "2026-05-07";
  const FRI = "2026-05-08";

  it("returns message when no entries exist", async () => {
    const text = await resultText(20, "meal_plan_get", { week_start: WEEK });
    expect(JSON.parse(text)).toEqual([]);
  });

  it("sets a single meal with name only", async () => {
    const text = await resultText(21, "meal_plan_set", {
      meals: [{ date: MON, name: "pasta" }],
    });
    const entries = JSON.parse(text) as Array<{ date: string; name: string }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]?.date).toBe(MON);
    expect(entries[0]?.name).toBe("pasta");
  });

  it("sets multiple meals with ingredients and steps", async () => {
    const text = await resultText(22, "meal_plan_set", {
      meals: [
        {
          date: TUE,
          name: "stir fry",
          ingredients: [{ name: "tofu", quantity: 400, unit: "g" }],
          steps: ["Press tofu", "Fry vegetables", "Combine"],
        },
        { date: WED, name: "soup" },
      ],
    });
    const entries = JSON.parse(text) as Array<{
      date: string;
      name: string;
      ingredients?: Array<{ name: string }>;
      steps?: string[];
    }>;
    expect(entries).toHaveLength(2);
    const tue = entries.find((e) => e.date === TUE);
    expect(tue?.name).toBe("stir fry");
    expect(tue?.ingredients?.[0]?.name).toBe("tofu");
    expect(tue?.steps).toHaveLength(3);
  });

  it("retrieves by week_start", async () => {
    const text = await resultText(23, "meal_plan_get", { week_start: WEEK });
    const entries = JSON.parse(text) as Array<{ date: string; name: string }>;
    expect(entries.some((e) => e.date === MON && e.name === "pasta")).toBe(true);
    expect(entries.some((e) => e.date === TUE && e.name === "stir fry")).toBe(true);
    expect(entries.some((e) => e.date === WED && e.name === "soup")).toBe(true);
  });

  it("retrieves a single day", async () => {
    const text = await resultText(24, "meal_plan_get", { date: TUE });
    const entries = JSON.parse(text) as Array<{ date: string; name: string }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]?.date).toBe(TUE);
  });

  it("retrieves an arbitrary date range", async () => {
    const text = await resultText(25, "meal_plan_get", { date_from: TUE, date_to: WED });
    const entries = JSON.parse(text) as Array<{ date: string }>;
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.date).sort()).toEqual([TUE, WED]);
  });

  it("upserts — updating an existing entry", async () => {
    await resultText(26, "meal_plan_set", {
      meals: [{ date: MON, name: "updated pasta", steps: ["Boil water", "Cook pasta"] }],
    });
    const text = await resultText(27, "meal_plan_get", { date: MON });
    const entries = JSON.parse(text) as Array<{ name: string; steps?: string[] }>;
    expect(entries[0]?.name).toBe("updated pasta");
    expect(entries[0]?.steps).toHaveLength(2);
  });

  it("adds more days without affecting existing ones", async () => {
    await resultText(28, "meal_plan_set", {
      meals: [
        { date: THU, name: "tacos" },
        { date: FRI, name: "pizza" },
      ],
    });
    const text = await resultText(29, "meal_plan_get", { week_start: WEEK });
    const entries = JSON.parse(text) as Array<{ date: string; name: string }>;
    expect(entries.some((e) => e.date === WED && e.name === "soup")).toBe(true);
    expect(entries.some((e) => e.date === THU && e.name === "tacos")).toBe(true);
    expect(entries.some((e) => e.date === FRI && e.name === "pizza")).toBe(true);
  });

  it("deletes specific entries", async () => {
    const text = await resultText(30, "meal_plan_delete", { dates: [WED, THU] });
    expect(JSON.parse(text)).toEqual({ deleted: 2 });
    const remaining = await resultText(31, "meal_plan_get", { week_start: WEEK });
    const entries = JSON.parse(remaining) as Array<{ date: string }>;
    expect(entries.every((e) => e.date !== WED && e.date !== THU)).toBe(true);
  });

  it("returns error when meals is missing", async () => {
    const res = await call(32, "meal_plan_set", {});
    expect(res.result?.["isError"]).toBe(true);
  });

  it("returns error when a meal entry is missing date", async () => {
    const res = await call(33, "meal_plan_set", { meals: [{ name: "pasta" }] });
    expect(res.result?.["isError"]).toBe(true);
  });

  // Use a separate week to avoid disturbing MON/TUE/FRI state that later describe blocks depend on.
  const NEXT_MON = "2026-05-11";
  const NEXT_TUE = "2026-05-12";
  const NEXT_WED = "2026-05-13";

  it("moves a meal atomically — clear entry + set entry in same call", async () => {
    // Seed NEXT_MON, then move it to NEXT_WED: pass both in one meals array
    await resultText(34, "meal_plan_set", { meals: [{ date: NEXT_MON, name: "lasagne" }] });
    await resultText(35, "meal_plan_set", {
      meals: [{ date: NEXT_WED, name: "lasagne" }, { date: NEXT_MON }],
    });
    const entries = JSON.parse(await resultText(36, "meal_plan_get", { date_from: NEXT_MON, date_to: NEXT_WED })) as Array<{ date: string }>;
    expect(entries.some(e => e.date === NEXT_MON)).toBe(false);
    expect(entries.some(e => e.date === NEXT_WED)).toBe(true);
  });

  it("swaps two meals atomically by passing both entries (no delete_dates needed)", async () => {
    // Seed NEXT_TUE + NEXT_WED, then swap by passing both with flipped names
    await resultText(37, "meal_plan_set", {
      meals: [
        { date: NEXT_TUE, name: "curry" },
        { date: NEXT_WED, name: "lasagne" },
      ],
    });
    await resultText(38, "meal_plan_set", {
      meals: [
        { date: NEXT_TUE, name: "lasagne" },
        { date: NEXT_WED, name: "curry" },
      ],
    });
    const tue = JSON.parse(await resultText(39, "meal_plan_get", { date: NEXT_TUE })) as Array<{ name: string }>;
    const wed = JSON.parse(await resultText(40, "meal_plan_get", { date: NEXT_WED })) as Array<{ name: string }>;
    expect(tue[0]?.name).toBe("lasagne");
    expect(wed[0]?.name).toBe("curry");
  });
});

// ── Preferences ───────────────────────────────────────────────────────────

describe("preferences", () => {
  it("returns message when no preferences are set", async () => {
    const text = await resultText(40, "preferences_list");
    expect(text).toContain("No preferences set");
  });

  it("sets a new preference", async () => {
    const text = await resultText(41, "preferences_set", {
      key: "dietary",
      value: "vegetarian",
      notes: "No meat or fish",
    });
    const pref = JSON.parse(text) as Record<string, unknown>;
    expect(pref["key"]).toBe("dietary");
    expect(pref["value"]).toBe("vegetarian");
    expect(pref["notes"]).toBe("No meat or fish");
  });

  it("lists the created preference", async () => {
    const text = await resultText(42, "preferences_list");
    const prefs = JSON.parse(text) as Array<{ key: string; value: string }>;
    expect(prefs.some((p) => p.key === "dietary" && p.value === "vegetarian")).toBe(true);
  });

  it("sets a second preference", async () => {
    await resultText(43, "preferences_set", { key: "allergy", value: "nut-free" });
    const text = await resultText(44, "preferences_list");
    const prefs = JSON.parse(text) as Array<{ key: string }>;
    expect(prefs.length).toBe(2);
  });

  it("updates an existing preference and records history", async () => {
    await resultText(45, "preferences_set", { key: "dietary", value: "vegan" });
    const text = await resultText(46, "preferences_list", { key: "dietary", include_history: true });
    const data = JSON.parse(text) as {
      preferences: Array<{ value: string }>;
      history: Array<{ old_value: string | null; new_value: string }>;
    };
    expect(data.preferences[0]?.value).toBe("vegan");
    expect(data.history.length).toBeGreaterThanOrEqual(2);
    const firstEntry = data.history[data.history.length - 1];
    expect(firstEntry?.old_value).toBeNull();
    expect(firstEntry?.new_value).toBe("vegetarian");
  });

  it("filters to a specific key", async () => {
    const text = await resultText(47, "preferences_list", { key: "allergy" });
    const prefs = JSON.parse(text) as Array<{ key: string }>;
    expect(prefs.length).toBe(1);
    expect(prefs[0]?.key).toBe("allergy");
  });

  it("deletes a preference and records the deletion", async () => {
    const text = await resultText(48, "preferences_delete", { key: "allergy" });
    expect(text).toContain("Deleted preference: allergy");
    const listText = await resultText(49, "preferences_list");
    const prefs = JSON.parse(listText) as Array<{ key: string }>;
    expect(prefs.every((p) => p.key !== "allergy")).toBe(true);
  });

  it("returns error when preferences_set called without key", async () => {
    const res = await call(50, "preferences_set", { value: "vegan" });
    expect(res.result?.["isError"]).toBe(true);
  });
});

// ── Meal feedback & search ────────────────────────────────────────────────

describe("meal feedback and search", () => {
  const MON = "2026-05-04";
  const TUE = "2026-05-05";
  const WED = "2026-05-06";

  it("adds feedback to a meal and snapshots the meal entry", async () => {
    const text = await resultText(60, "meal_feedback_set", {
      date: MON,
      rating: 4,
      notes: "Pasta was great, slightly overcooked",
      tags: ["family_favorite", "quick"],
    });
    const data = JSON.parse(text) as Record<string, unknown>;
    expect(data["date"]).toBe(MON);
    expect(data["rating"]).toBe(4);
    expect(data["tags"]).toContain("family_favorite");
    const snapshot = data["meal_snapshot"] as Record<string, unknown>;
    expect(snapshot["name"]).toBe("updated pasta");
  });

  it("adds feedback to a second meal", async () => {
    await resultText(61, "meal_feedback_set", {
      date: TUE,
      rating: 5,
      notes: "Best stir fry ever, will repeat",
      tags: ["would_repeat"],
    });
  });

  it("updates existing feedback", async () => {
    const text = await resultText(62, "meal_feedback_set", {
      date: MON,
      rating: 3,
      notes: "Actually pasta was a bit bland",
    });
    const data = JSON.parse(text) as Record<string, unknown>;
    expect(data["rating"]).toBe(3);
    expect(data["notes"]).toBe("Actually pasta was a bit bland");
  });

  it("searches by keyword in meal name", async () => {
    const text = await resultText(63, "meal_search", { query: "pasta" });
    const results = JSON.parse(text) as Array<{ name: string }>;
    expect(results.some((r) => r.name.includes("pasta"))).toBe(true);
  });

  it("searches by keyword in feedback notes", async () => {
    const text = await resultText(64, "meal_search", { query: "stir fry" });
    const results = JSON.parse(text) as Array<{ name: string }>;
    expect(results.length).toBeGreaterThanOrEqual(1);
  });

  it("filters by minimum rating", async () => {
    const text = await resultText(65, "meal_search", { min_rating: 5 });
    const results = JSON.parse(text) as Array<{ feedback?: { rating: number } }>;
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => (r.feedback?.rating ?? 0) >= 5)).toBe(true);
  });

  it("filters by tag", async () => {
    const text = await resultText(66, "meal_search", { tag: "would_repeat" });
    const results = JSON.parse(text) as Array<{ feedback?: { tags: string[] } }>;
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r.feedback?.tags.includes("would_repeat"))).toBe(true);
  });

  it("searches by ingredient keyword", async () => {
    // TUE has tofu as ingredient (set in meal plans describe block above)
    const text = await resultText(67, "meal_search", { query: "tofu" });
    const results = JSON.parse(text) as Array<{ name: string }>;
    expect(results.some((r) => r.name === "stir fry")).toBe(true);
  });

  it("returns empty array for unmatched query", async () => {
    const text = await resultText(68, "meal_search", { query: "xyzzy_no_match" });
    expect(JSON.parse(text)).toEqual([]);
  });

  it("returns error when meal_feedback_set is missing date", async () => {
    const res = await call(69, "meal_feedback_set", { rating: 3 });
    expect(res.result?.["isError"]).toBe(true);
  });

  it("returns error when adding feedback for a date with no meal", async () => {
    const res = await call(72, "meal_feedback_set", { date: "2020-01-01", rating: 4 });
    const content = res.result?.["content"] as Array<{ type: string; text: string }>;
    expect(res.result?.["isError"]).toBe(true);
    expect(content?.[0]?.text).toContain("No meal set for 2020-01-01");
  });

  it("returns error when meal_feedback_set has no feedback fields", async () => {
    const res = await call(70, "meal_feedback_set", { date: WED });
    expect(res.result?.["isError"]).toBe(true);
  });

  it("returns error when meal_search has no filters", async () => {
    const res = await call(71, "meal_search", {});
    expect(res.result?.["isError"]).toBe(true);
  });

  it("creates a new feedback record when the meal changes", async () => {
    // Replace MON's meal with something entirely different
    await resultText(601, "meal_plan_set", {
      meals: [{ date: MON, name: "risotto" }],
    });
    // Feedback for the new meal → should create a NEW record snapshotting "risotto"
    const text = await resultText(602, "meal_feedback_set", {
      date: MON,
      rating: 5,
      notes: "Risotto was excellent",
    });
    const data = JSON.parse(text) as Record<string, unknown>;
    const snapshot = data["meal_snapshot"] as Record<string, unknown>;
    expect(snapshot["name"]).toBe("risotto");
  });

  it("edits the current-meal feedback when the meal is unchanged", async () => {
    // MON is still "risotto" — updating feedback should edit the existing risotto row
    const text = await resultText(603, "meal_feedback_set", {
      date: MON,
      notes: "Risotto was excellent — will make again",
    });
    const data = JSON.parse(text) as Record<string, unknown>;
    expect((data["meal_snapshot"] as Record<string, unknown>)["name"]).toBe("risotto");
    // Rating from the previous call should be preserved
    expect(data["rating"]).toBe(5);
  });

  it("meal_search returns feedback matching the current meal", async () => {
    // Search for "risotto" — should find MON with the risotto feedback
    const text = await resultText(604, "meal_search", { query: "risotto" });
    const results = JSON.parse(text) as Array<{ date: string; feedback?: { rating: number; meal_snapshot: { name: string } } }>;
    const mon = results.find((r) => r.date === MON);
    expect(mon).toBeDefined();
    // Feedback is nested; snapshot must reflect the risotto version, not the old pasta one
    expect(mon!.feedback?.meal_snapshot.name).toBe("risotto");
    expect(mon!.feedback?.rating).toBe(5);
  });
});

// ── Meal plan suggest ─────────────────────────────────────────────────────

describe("meal_plan_suggest", () => {
  it("returns empty array when vector index has no results", async () => {
    // MEAL_EMBEDDINGS.query is mocked to return empty matches.
    // Ensure at least one pantry item is in stock so the tool reaches the query step.
    await resultText(700, "pantry_update", { name: "suggest-test-item", in_stock: true });
    const res = await call(701, "meal_plan_suggest", {});
    const content = res.result?.["content"] as Array<{ type: string; text: string }>;
    expect(res.result?.["isError"]).toBeUndefined();
    expect(JSON.parse(content?.[0]?.text ?? "null")).toEqual([]);
  });
});

// ── Grocery list ──────────────────────────────────────────────────────────

describe("grocery_list", () => {
  // Uses a separate week (2026-06-01 to 2026-06-07) to avoid interfering with
  // the meal plan tests above. Pantry state from the pantry tests is still live:
  //   eggs  — dairy,  in_stock=1
  //   milk  — dairy,  in_stock=0  (marked out)
  //   olive oil — pantry, in_stock=1

  const FROM = "2026-06-01";
  const TO = "2026-06-07";
  const MON = "2026-06-01";
  const TUE = "2026-06-02";

  it("returns empty list when no meals are planned", async () => {
    const text = await resultText(80, "grocery_list", { date_from: FROM, date_to: TO });
    expect(JSON.parse(text)).toEqual([]);
  });

  it("excludes ingredients that are in stock in the pantry", async () => {
    await resultText(81, "meal_plan_set", {
      meals: [{ date: MON, name: "omelette", ingredients: [{ name: "eggs", quantity: 3, unit: "count" }] }],
    });
    const text = await resultText(82, "grocery_list", { date_from: FROM, date_to: TO });
    const items = JSON.parse(text) as Array<{ name: string }>;
    expect(items.every(i => i.name !== "eggs")).toBe(true);
  });

  it("includes ingredients that are out of stock", async () => {
    await resultText(83, "meal_plan_set", {
      meals: [{ date: MON, name: "omelette", ingredients: [
        { name: "eggs", quantity: 3, unit: "count" },
        { name: "milk", quantity: 200, unit: "ml" },
      ] }],
    });
    const text = await resultText(84, "grocery_list", { date_from: FROM, date_to: TO });
    const items = JSON.parse(text) as Array<{ name: string; quantity: number; unit: string; category: string }>;
    const milk = items.find(i => i.name === "milk");
    expect(milk).toBeDefined();
    expect(milk?.quantity).toBe(200);
    expect(milk?.unit).toBe("ml");
    expect(milk?.category).toBe("dairy");
    expect(items.every(i => i.name !== "eggs")).toBe(true);
  });

  it("includes ingredients not present in the pantry at all", async () => {
    await resultText(85, "meal_plan_set", {
      meals: [{ date: TUE, name: "salad", ingredients: [{ name: "spinach", quantity: 100, unit: "g" }] }],
    });
    const text = await resultText(86, "grocery_list", { date_from: FROM, date_to: TO });
    const items = JSON.parse(text) as Array<{ name: string; category: string | null }>;
    const spinach = items.find(i => i.name === "spinach");
    expect(spinach).toBeDefined();
    expect(spinach?.category).toBeNull();
  });

  it("aggregates the same ingredient across multiple meals", async () => {
    // MON already has milk 200ml; add TUE with milk 150ml
    await resultText(87, "meal_plan_set", {
      meals: [{ date: TUE, name: "pancakes", ingredients: [
        { name: "milk", quantity: 150, unit: "ml" },
        { name: "spinach", quantity: 100, unit: "g" },
      ] }],
    });
    const text = await resultText(88, "grocery_list", { date_from: FROM, date_to: TO });
    const items = JSON.parse(text) as Array<{ name: string; quantity: number; unit: string }>;
    const milk = items.find(i => i.name === "milk");
    expect(milk?.quantity).toBe(350); // 200 + 150
    expect(milk?.unit).toBe("ml");
  });

  it("merges same-name ingredients with different units, dropping quantity/unit when they can't convert", async () => {
    await resultText(89, "meal_plan_set", {
      meals: [{ date: TUE, name: "pancakes", ingredients: [
        { name: "milk", quantity: 1, unit: "can" },
        { name: "milk", quantity: 150, unit: "ml" },
      ] }],
    });
    const text = await resultText(90, "grocery_list", { date_from: FROM, date_to: TO });
    const items = JSON.parse(text) as Array<{ name: string; quantity?: number; unit?: string }>;
    const milkEntries = items.filter(i => i.name === "milk");
    expect(milkEntries.length).toBe(1);
    expect(milkEntries[0]?.quantity).toBeUndefined();
    expect(milkEntries[0]?.unit).toBeUndefined();
  });

  it("includes out-of-stock keep_in_stock items even when not in any meal", async () => {
    // olive oil is in_stock=1; mark it out and flag keep_in_stock
    await resultText(91, "pantry_update", { name: "olive oil", keep_in_stock: true });
    await resultText(92, "pantry_mark_out", { names: ["olive oil"] });
    // use a week with no meals so only keep_in_stock items appear
    const text = await resultText(93, "grocery_list", { date_from: "2026-07-01", date_to: "2026-07-07" });
    const items = JSON.parse(text) as Array<{ name: string }>;
    expect(items.some(i => i.name === "olive oil")).toBe(true);
  });

  it("excludes keep_in_stock items when include_keep_in_stock is false", async () => {
    const text = await resultText(94, "grocery_list", {
      date_from: "2026-07-01",
      date_to: "2026-07-07",
      include_keep_in_stock: false,
    });
    const items = JSON.parse(text) as Array<{ name: string }>;
    expect(items.every(i => i.name !== "olive oil")).toBe(true);
  });
});

// ── Nutrition / calorie tracking ─────────────────────────────────────────

describe("nutrition", () => {
  const DAY = "2026-08-10";

  it("lists empty macros on first call", async () => {
    const text = await resultText(100, "ingredient_macros_list");
    expect(JSON.parse(text)).toEqual([]);
  });

  it("stores macros for an ingredient, including fiber/saturated fat/sodium", async () => {
    const text = await resultText(101, "ingredient_macros_set", {
      name: "chicken breast",
      serving_size: 100,
      serving_unit: "g",
      calories: 165,
      protein_g: 31,
      carbs_g: 0,
      fat_g: 3.6,
      fiber_g: 0,
      saturated_fat_g: 1,
      sodium_mg: 74,
    });
    const macros = JSON.parse(text) as Record<string, unknown>;
    expect(macros["name"]).toBe("chicken breast");
    expect(macros["calories"]).toBe(165);
    expect(macros["protein_g"]).toBe(31);
    expect(macros["fiber_g"]).toBe(0);
    expect(macros["saturated_fat_g"]).toBe(1);
    expect(macros["sodium_mg"]).toBe(74);
  });

  it("defaults serving_size/unit and returns them on list", async () => {
    await resultText(102, "ingredient_macros_set", { name: "banana", calories: 89 });
    const text = await resultText(103, "ingredient_macros_list");
    const macros = JSON.parse(text) as Array<Record<string, unknown>>;
    const banana = macros.find((m) => m["name"] === "banana");
    expect(banana?.["serving_size"]).toBe(100);
    expect(banana?.["serving_unit"]).toBe("g");
    expect(banana?.["protein_g"]).toBeNull();
  });

  it("returns error when ingredient_macros_set called without calories", async () => {
    const res = await call(104, "ingredient_macros_set", { name: "rice" });
    expect(res.result?.["isError"]).toBe(true);
  });

  it("rejects a non-positive serving_size", async () => {
    const zero = await call(1040, "ingredient_macros_set", { name: "rice", calories: 130, serving_size: 0 });
    expect(zero.result?.["isError"]).toBe(true);
    const negative = await call(1041, "ingredient_macros_set", { name: "rice", calories: 130, serving_size: -50 });
    expect(negative.result?.["isError"]).toBe(true);
  });

  it("clears a previously stored macro field via explicit null, while omitted fields are preserved", async () => {
    await resultText(1050, "ingredient_macros_set", { name: "clearable snack", calories: 100, protein_g: 5, fat_g: 2 });
    const text = await resultText(1051, "ingredient_macros_set", { name: "clearable snack", calories: 100, protein_g: null });
    const macros = JSON.parse(text) as Record<string, unknown>;
    expect(macros["protein_g"]).toBeNull();
    expect(macros["fat_g"]).toBe(2);
  });

  it("rejects a food_log_add entry with no calories and no matching macros", async () => {
    const res = await call(105, "food_log_add", {
      date: DAY,
      entries: [{ name: "mystery item", meal_category: "lunch" }],
    });
    expect(res.result?.["isError"]).toBe(true);
    const content = res.result?.["content"] as Array<{ type: string; text: string }>;
    expect(content?.[0]?.text).toContain("mystery item");
  });

  it("logs an entry by scaling stored macros with quantity", async () => {
    const text = await resultText(106, "food_log_add", {
      date: DAY,
      entries: [{ name: "chicken breast", meal_category: "dinner", quantity: 200, unit: "g" }],
    });
    const data = JSON.parse(text) as { date: string; entries: Array<Record<string, unknown>>; totals: Record<string, number> };
    expect(data.date).toBe(DAY);
    expect(data.entries).toHaveLength(1);
    expect(data.entries[0]?.["calories"]).toBe(330); // 165 * 2
    expect(data.entries[0]?.["protein_g"]).toBe(62); // 31 * 2
    expect(data.entries[0]?.["saturated_fat_g"]).toBe(2); // 1 * 2
    expect(data.entries[0]?.["sodium_mg"]).toBe(148); // 74 * 2
    expect(data.totals.calories).toBe(330);
  });

  it("converts compatible units before scaling stored macros (kg vs. g)", async () => {
    const text = await resultText(1060, "food_log_add", {
      date: "2026-08-12",
      entries: [{ name: "chicken breast", meal_category: "dinner", quantity: 0.2, unit: "kg" }],
    });
    const data = JSON.parse(text) as { entries: Array<Record<string, unknown>> };
    expect(data.entries[0]?.["calories"]).toBe(330); // 0.2kg == 200g -> 165 * 2
    expect(data.entries[0]?.["protein_g"]).toBe(62); // 31 * 2
  });

  it("rejects an entry whose unit can't be converted to the stored macro's unit", async () => {
    const res = await call(1061, "food_log_add", {
      date: "2026-08-12",
      entries: [{ name: "chicken breast", meal_category: "dinner", quantity: 2, unit: "count" }],
    });
    expect(res.result?.["isError"]).toBe(true);
    const content = res.result?.["content"] as Array<{ type: string; text: string }>;
    expect(content?.[0]?.text).toContain("chicken breast");
  });

  it("logs a whole meal with explicit calories, no macros lookup needed", async () => {
    const text = await resultText(107, "food_log_add", {
      date: DAY,
      entries: [{ name: "veggie stir fry", meal_category: "lunch", calories: 420, protein_g: 15, carbs_g: 50, fat_g: 12 }],
    });
    const data = JSON.parse(text) as { entries: Array<Record<string, unknown>> };
    expect(data.entries[0]?.["name"]).toBe("veggie stir fry");
    expect(data.entries[0]?.["calories"]).toBe(420);
  });

  it("defaults meal_category to 'other' when omitted", async () => {
    const text = await resultText(108, "food_log_add", {
      date: DAY,
      entries: [{ name: "banana", quantity: 100 }],
    });
    const data = JSON.parse(text) as { entries: Array<Record<string, unknown>> };
    expect(data.entries[0]?.["meal_category"]).toBe("other");
  });

  it("gets the day's log with combined totals", async () => {
    const text = await resultText(109, "food_log_get", { date: DAY });
    const data = JSON.parse(text) as { date: string; entries: unknown[]; totals: Record<string, number> };
    expect(data.date).toBe(DAY);
    expect(data.entries).toHaveLength(3);
    expect(data.totals.calories).toBe(330 + 420 + 89);
  });

  it("returns zero totals for a day with nothing logged", async () => {
    const text = await resultText(110, "food_log_get", { date: "2026-08-11" });
    const data = JSON.parse(text) as { entries: unknown[]; totals: Record<string, number> };
    expect(data.entries).toEqual([]);
    expect(data.totals).toEqual({
      calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0,
      fiber_g: 0, saturated_fat_g: 0, sodium_mg: 0,
    });
  });

  it("gets a range as a per-day array", async () => {
    const text = await resultText(111, "food_log_get", { date_from: "2026-08-09", date_to: "2026-08-11" });
    const days = JSON.parse(text) as Array<{ date: string }>;
    expect(days).toHaveLength(1);
    expect(days[0]?.date).toBe(DAY);
  });

  it("deletes a single entry by id", async () => {
    const listText = await resultText(112, "food_log_get", { date: DAY });
    const { entries } = JSON.parse(listText) as { entries: Array<{ id: string; name: string }> };
    const bananaId = entries.find((e) => e.name === "banana")!.id;
    const text = await resultText(113, "food_log_delete", { ids: [bananaId] });
    expect(JSON.parse(text)).toEqual({ deleted: 1 });

    const after = await resultText(114, "food_log_get", { date: DAY });
    const afterData = JSON.parse(after) as { entries: unknown[] };
    expect(afterData.entries).toHaveLength(2);
  });

  it("deletes all entries for a date", async () => {
    const text = await resultText(115, "food_log_delete", { dates: [DAY] });
    expect(JSON.parse(text)).toEqual({ deleted: 2 });
    const after = await resultText(116, "food_log_get", { date: DAY });
    expect((JSON.parse(after) as { entries: unknown[] }).entries).toEqual([]);
  });

  it("returns error when food_log_delete called without ids or dates", async () => {
    const res = await call(117, "food_log_delete", {});
    expect(res.result?.["isError"]).toBe(true);
  });

  it("deletes an ingredient macro profile", async () => {
    const text = await resultText(118, "ingredient_macros_delete", { name: "banana" });
    expect(JSON.parse(text)).toEqual({ deleted: true });
    const list = await resultText(119, "ingredient_macros_list");
    expect((JSON.parse(list) as Array<{ name: string }>).some((m) => m.name === "banana")).toBe(false);
  });
});

// ── Re-logging a planned meal to the food diary ──────────────────────────

describe("food_log_log_meal", () => {
  const MEAL_DAY = "2026-08-20";

  it("returns error when no meal is planned for that date", async () => {
    const res = await call(120, "food_log_log_meal", { date: "2026-08-21" });
    expect(res.result?.["isError"]).toBe(true);
  });

  it("returns error when the meal has no ingredients", async () => {
    await resultText(121, "meal_plan_set", { meals: [{ date: MEAL_DAY, name: "takeout" }] });
    const res = await call(122, "food_log_log_meal", { date: MEAL_DAY });
    expect(res.result?.["isError"]).toBe(true);
    const content = res.result?.["content"] as Array<{ type: string; text: string }>;
    expect(content?.[0]?.text).toContain("no ingredients");
  });

  it("returns error when none of the ingredients have stored macros", async () => {
    await resultText(123, "meal_plan_set", {
      meals: [{ date: MEAL_DAY, name: "mystery casserole", ingredients: [{ name: "unobtainium", quantity: 1 }] }],
    });
    const res = await call(124, "food_log_log_meal", { date: MEAL_DAY });
    expect(res.result?.["isError"]).toBe(true);
  });

  it("computes and logs a meal's totals from its ingredients' stored macros", async () => {
    await resultText(125, "ingredient_macros_set", {
      name: "pasta", serving_size: 100, calories: 350, protein_g: 12, carbs_g: 70, fat_g: 2,
    });
    await resultText(126, "ingredient_macros_set", {
      name: "tomato sauce", serving_size: 100, calories: 40, protein_g: 1.5, carbs_g: 8, sodium_mg: 300,
    });
    await resultText(127, "meal_plan_set", {
      meals: [{
        date: MEAL_DAY,
        name: "pasta with tomato sauce",
        ingredients: [
          { name: "pasta", quantity: 200 },
          { name: "tomato sauce", quantity: 150 },
          { name: "parmesan", quantity: 20 }, // no stored macros — should be reported as missing
        ],
      }],
    });

    const text = await resultText(128, "food_log_log_meal", { date: MEAL_DAY, meal_category: "dinner" });
    const data = JSON.parse(text) as {
      date: string;
      entries: Array<Record<string, unknown>>;
      totals: Record<string, number>;
      missing_macros_for?: string[];
    };
    expect(data.date).toBe(MEAL_DAY);
    expect(data.entries).toHaveLength(1);
    const entry = data.entries[0]!;
    expect(entry["name"]).toBe("pasta with tomato sauce");
    expect(entry["meal_category"]).toBe("dinner");
    expect(entry["calories"]).toBe(700 + 60); // 350*2 + 40*1.5
    expect(entry["protein_g"]).toBe(24 + 2.25); // 12*2 + 1.5*1.5
    expect(entry["sodium_mg"]).toBe(450); // 300*1.5
    expect(data.missing_macros_for).toEqual(["parmesan"]);
  });

  it("skips and reports an ingredient whose unit can't be converted to its stored macro's unit", async () => {
    const MISMATCH_DAY = "2026-08-26";
    await resultText(1070, "meal_plan_set", {
      meals: [{
        date: MISMATCH_DAY,
        name: "pasta only",
        ingredients: [{ name: "pasta", quantity: 2, unit: "count" }], // pasta macros are per 100g
      }],
    });
    const res = await call(1071, "food_log_log_meal", { date: MISMATCH_DAY });
    // No ingredient could be scaled at all, so there's nothing to log.
    expect(res.result?.["isError"]).toBe(true);
    const content = res.result?.["content"] as Array<{ type: string; text: string }>;
    expect(content?.[0]?.text).toContain("pasta only");
  });

  it("defaults log_date to the meal's own date and meal_category to 'dinner' when omitted", async () => {
    const DEFAULT_DAY = "2026-08-25";
    await resultText(129, "ingredient_macros_set", { name: "oats", serving_size: 100, calories: 380, protein_g: 13 });
    await resultText(130, "meal_plan_set", {
      meals: [{ date: DEFAULT_DAY, name: "oatmeal", ingredients: [{ name: "oats", quantity: 50 }] }],
    });

    const text = await resultText(131, "food_log_log_meal", { date: DEFAULT_DAY });
    const data = JSON.parse(text) as {
      date: string;
      entries: Array<{ name: string; meal_category: string; calories: number }>;
    };
    expect(data.date).toBe(DEFAULT_DAY);
    expect(data.entries).toHaveLength(1);
    expect(data.entries[0]?.name).toBe("oatmeal");
    expect(data.entries[0]?.meal_category).toBe("dinner");
    expect(data.entries[0]?.calories).toBe(190); // 380 * (50/100)
  });

  it("logs against a different log_date when provided", async () => {
    const text = await resultText(132, "food_log_log_meal", { date: MEAL_DAY, log_date: "2026-08-22", meal_category: "lunch" });
    const data = JSON.parse(text) as { date: string; entries: Array<{ meal_category: string }> };
    expect(data.date).toBe("2026-08-22");
    expect(data.entries[0]?.meal_category).toBe("lunch");
  });
});
