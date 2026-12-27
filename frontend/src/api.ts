import { getValidToken, clearTokens } from "./auth.ts";
export type { PantryItem, MealIngredient, MealEntryData, GroceryItem, IngredientMacrosData, FoodLogEntryData, NutritionTotals, SupermarketProduct, PricedGroceryItem, GroceryPricing, IngredientDetail, MealSlot, PlanTargets, PlanEvaluation, TargetStatus, NutrientRange, ActivityDay, ActivityEntry, ActivitySettings } from "../../types/shared.ts";
import { MEAL_SLOTS } from "../../types/shared.ts";
import type { PantryItem, MealIngredient, MealEntryData, GroceryItem, IngredientMacrosData, FoodLogEntryData, NutritionTotals, SupermarketProduct, GroceryPricing, IngredientDetail, MealSlot, PlanTargets, PlanEvaluation, NutrientRange, ActivityDay, ActivitySettings } from "../../types/shared.ts";

const WORKER_BASE = import.meta.env.VITE_WORKER_URL ?? "";


// ── Transport ─────────────────────────────────────────────────────────────

async function mcpCall<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const devToken = import.meta.env.VITE_DEV_TOKEN as string | undefined;
  const authHeaders: Record<string, string> = {};

  if (devToken) {
    authHeaders["X-Dev-Token"] = devToken;
  } else {
    const token = await getValidToken();
    if (!token) {
      clearTokens();
      throw new AuthError("Not authenticated");
    }
    authHeaders["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${WORKER_BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });

  if (res.status === 401) {
    clearTokens();
    throw new AuthError("Session expired");
  }

  if (!res.ok) throw new Error(`MCP request failed: ${res.status}`);

  const { result, error } = (await res.json()) as {
    result?: { content: Array<{ type: string; text: string }>; isError?: boolean };
    error?: { message: string };
  };

  if (error) throw new Error(error.message);
  if (!result) throw new Error("Empty MCP response");
  if (result.isError) throw new Error(result.content[0]?.text ?? "Tool error");

  const text = result.content[0]?.text ?? "";
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Tool response was not valid JSON: ${text}`);
  }
}

async function apiCall<T>(path: string, options: RequestInit = {}): Promise<T> {
  const devToken = import.meta.env.VITE_DEV_TOKEN as string | undefined;
  const authHeaders: Record<string, string> = {};

  if (devToken) {
    authHeaders["X-Dev-Token"] = devToken;
  } else {
    const token = await getValidToken();
    if (!token) {
      clearTokens();
      throw new AuthError("Not authenticated");
    }
    authHeaders["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${WORKER_BASE}${path}`, {
    ...options,
    headers: { ...authHeaders, ...(options.headers as Record<string, string> ?? {}) },
  });

  if (res.status === 401) {
    clearTokens();
    throw new AuthError("Session expired");
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Request failed: ${res.status}`);
  }

  return res.json() as Promise<T>;
}

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

// ── Public API ────────────────────────────────────────────────────────────

export const listPantryItems = (opts: {
  category?: string;
  in_stock?: boolean;
} = {}) => mcpCall<PantryItem[]>("pantry_list", opts as Record<string, unknown>);

export const updatePantryItem = (item: {
  name: string;
  category?: string;
  quantity?: number;
  unit?: string;
  in_stock?: boolean;
  keep_in_stock?: boolean;
}) => mcpCall<PantryItem>("pantry_update", item as Record<string, unknown>);

export const markItemsOut = (names: string[]) =>
  mcpCall<void>("pantry_mark_out", { names });

export const deletePantryItem = (name: string) =>
  mcpCall<{ deleted: boolean }>("pantry_delete", { name });

export const bulkUpdatePantry = (
  items: Array<{
    name: string;
    category?: string;
    quantity?: number;
    unit?: string;
    in_stock?: boolean;
    keep_in_stock?: boolean;
  }>,
) => mcpCall<PantryItem[]>("pantry_bulk_update", { items });

export const getMealPlan = (dateFrom: string, dateTo: string) =>
  mcpCall<MealEntryData[]>("meal_plan_get", { date_from: dateFrom, date_to: dateTo });

export { MEAL_SLOTS };

export const setMeals = (meals: Array<MealEntryData | { date: string; slot?: MealSlot }>) =>
  mcpCall<MealEntryData[]>("meal_plan_set", { meals });

export const deleteMeals = (dates: string[], slot?: MealSlot) =>
  mcpCall<void>("meal_plan_delete", { dates, slot });

/** Moves a meal and its rating, swapping with any meal at the destination. */
export const moveMeal = (from: { date: string; slot: MealSlot }, to: { date: string; slot: MealSlot }) =>
  mcpCall<MealEntryData[]>("meal_plan_move", {
    from_date: from.date,
    from_slot: from.slot,
    to_date: to.date,
    to_slot: to.slot,
  });

export interface MealFeedback {
  date: string;
  rating?: number;
  notes?: string;
  tags?: string[];
}

export const getMealFeedback = (date: string, slot?: MealSlot) =>
  mcpCall<MealFeedback | null>("meal_feedback_get", { date, slot });

export const setMealFeedback = (feedback: { date: string; slot?: MealSlot; rating?: number; notes?: string; tags?: string[] }) =>
  mcpCall<MealFeedback>("meal_feedback_set", feedback as Record<string, unknown>);

export const getGroceryList = (dateFrom: string, dateTo: string, includeKeepInStock = true) =>
  mcpCall<GroceryItem[]>("grocery_list", { date_from: dateFrom, date_to: dateTo, include_keep_in_stock: includeKeepInStock });

export interface MealSearchResult {
  date: string;
  slot: MealSlot;
  name: string;
  ingredients?: MealIngredient[];
  steps?: string[];
  feedback?: {
    rating?: number;
    notes?: string;
    tags?: string[];
  };
}

export interface MealSuggestion {
  date: string;
  slot: MealSlot;
  name: string;
  rating?: number;
  tags?: string[];
  ingredients_in_stock?: string[];
  ingredients_missing?: string[];
}

export const searchMeals = (args: {
  query?: string;
  min_rating?: number;
  max_rating?: number;
  tag?: string;
}): Promise<MealSearchResult[]> =>
  mcpCall<MealSearchResult[]>("meal_search", args as Record<string, unknown>);

export const suggestMeals = (args: {
  min_rating?: number;
  limit?: number;
} = {}): Promise<MealSuggestion[]> =>
  mcpCall<MealSuggestion[]>("meal_plan_suggest", args as Record<string, unknown>);

// ── Google Keep integration API ───────────────────────────────────────────

export interface IntegrationStatus {
  connected: boolean;
  email?: string | null;
  keep_list_id?: string | null;
}

export const getGoogleIntegrationStatus = () =>
  apiCall<IntegrationStatus>("/integrations/google");

export const startGoogleIntegrationConnect = () =>
  apiCall<{ redirect_url: string }>("/integrations/google/authorize", { method: "POST" });

export const disconnectGoogleIntegration = () =>
  apiCall<{ success: boolean }>("/integrations/google", { method: "DELETE" });

export const submitOAuthTokenExchange = (email: string, oauthToken: string) =>
  apiCall<{ success: boolean }>("/integrations/google/exchange-oauth-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, oauth_token: oauthToken }),
  });

export const submitManualMasterToken = (email: string, masterToken: string) =>
  apiCall<{ success: boolean }>("/integrations/google/manual-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, master_token: masterToken }),
  });

// ── Calorie / macro tracking ──────────────────────────────────────────────

export const listIngredientMacros = () =>
  mcpCall<IngredientMacrosData[]>("ingredient_macros_list", {});

export const setIngredientMacros = (macros: {
  name: string;
  serving_size?: number;
  serving_unit?: string;
  calories: number;
  // null explicitly clears a previously stored value; omitting the key leaves it unchanged.
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  fiber_g?: number | null;
  saturated_fat_g?: number | null;
  sodium_mg?: number | null;
  unit_size?: number | null;
  portion_size?: number | null;
  portion_unit?: string;
}) => mcpCall<IngredientMacrosData>("ingredient_macros_set", macros as Record<string, unknown>);

export const deleteIngredientMacros = (name: string) =>
  mcpCall<{ deleted: boolean }>("ingredient_macros_delete", { name });

export interface FoodLogDay {
  date: string;
  entries: FoodLogEntryData[];
  totals: NutritionTotals;
  incomplete?: Partial<Record<keyof NutritionTotals, string[]>>;
  missing_macros_for?: string[];
}

export interface FoodLogEntryInput {
  name: string;
  meal_category?: string;
  quantity?: number;
  unit?: string;
  calories?: number;
  protein_g?: number;
  carbs_g?: number;
  fat_g?: number;
  fiber_g?: number;
  saturated_fat_g?: number;
  sodium_mg?: number;
}

export const addFoodLogEntries = (date: string, entries: FoodLogEntryInput[]) =>
  mcpCall<FoodLogDay>("food_log_add", { date, entries: entries as unknown as Record<string, unknown>[] });

export const getFoodLogDay = (date: string) =>
  mcpCall<FoodLogDay>("food_log_get", { date });

export const getFoodLogRange = (dateFrom: string, dateTo: string) =>
  mcpCall<FoodLogDay[]>("food_log_get", { date_from: dateFrom, date_to: dateTo });

export const deleteFoodLogEntries = (opts: { ids?: string[]; dates?: string[] }) =>
  mcpCall<{ deleted: number }>("food_log_delete", opts as Record<string, unknown>);

export const logMealToFoodLog = (
  date: string,
  opts: { log_date?: string; meal_category?: string; slot?: MealSlot; portions?: number } = {},
) => mcpCall<FoodLogDay & { portion?: string }>("food_log_log_meal", { date, ...opts });

// ── Targets and plan evaluation ───────────────────────────────────────────

export async function getPlanTargets(): Promise<PlanTargets> {
  // With nothing saved, the tool answers in prose rather than an empty list.
  const [preference] = await mcpCall<{ value: string }[]>("preferences_list", { key: "nutrition_targets" }).catch(
    (err: unknown) => {
      if (err instanceof Error && err.message.includes("No preference found")) return [];
      throw err;
    },
  );
  if (!preference) return { per_day: {} };
  try {
    const parsed = JSON.parse(preference.value) as Partial<PlanTargets>;
    return { ...parsed, per_day: parsed.per_day ?? {} };
  } catch {
    return { per_day: {} };
  }
}

// null clears a value; a key left out is unchanged.
export const setPlanTargets = (targets: {
  per_day: Partial<Record<keyof NutritionTotals, NutrientRange | null>>;
  base_calories: NutrientRange | null;
  budget_per_week: number | null;
  servings: number | null;
}) => mcpCall<PlanTargets>("plan_targets_set", targets as unknown as Record<string, unknown>);

export const evaluatePlan = (dateFrom: string, dateTo: string, opts: { costs?: boolean } = {}) =>
  mcpCall<PlanEvaluation>("meal_plan_evaluate", { date_from: dateFrom, date_to: dateTo, ...opts });

export const exportGroceryListToKeep = (params: {
  date_from: string;
  date_to: string;
  title?: string;
}) =>
  apiCall<{ success: boolean; node_id: string; url?: string }>(
    "/integrations/google/keep/export",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    },
  );

// ── Supermarket ───────────────────────────────────────────────────────────

export interface SupermarketStore {
  id: string;
  name: string;
  address?: string;
}

export const listSupermarketStores = () =>
  mcpCall<{ current_store_id: string | null; stores: SupermarketStore[] }>("supermarket_store_list", {});

export const setSupermarketStore = (storeId: string) =>
  mcpCall<{ store: SupermarketStore }>("supermarket_store_set", { store_id: storeId });

export const searchSupermarketProducts = (query: string) =>
  mcpCall<{ products: SupermarketProduct[] }>("supermarket_product_search", { query });

export const linkIngredientProduct = (name: string, productId: string) =>
  mcpCall<{ name: string }>("supermarket_product_link", { name, product_id: productId });

export const unlinkIngredientProduct = (name: string) =>
  mcpCall<{ removed: boolean }>("supermarket_product_unlink", { name });

export const priceGroceryList = (dateFrom: string, dateTo: string, includeKeepInStock = true) =>
  mcpCall<GroceryPricing>("grocery_list_price", {
    date_from: dateFrom,
    date_to: dateTo,
    include_keep_in_stock: includeKeepInStock,
  });

export const getIngredient = (name: string) => mcpCall<IngredientDetail>("ingredient_get", { name });

export const mergeIngredientNames = (name: string, aliases: string[]) =>
  mcpCall<IngredientDetail>("ingredient_merge", { name, aliases });

export const unmergeIngredientNames = (aliases: string[]) =>
  mcpCall<{ removed: number }>("ingredient_unmerge", { aliases });

export const renamePantryItem = (name: string, newName: string) =>
  mcpCall<{ name: string }>("pantry_rename", { name, new_name: newName });

export const importProductNutrition = (name: string, productId: string) =>
  mcpCall<IngredientMacrosData>("supermarket_macros_import", { name, product_id: productId, overwrite: true });

export const listIngredients = () =>
  mcpCall<{ ingredients: { name: string; aliases: string[] }[] }>("ingredient_list", {});

// ── Activity and Strava ───────────────────────────────────────────────────

export const getActivityDay = (date: string) => mcpCall<ActivityDay>("activity_get", { date });

export const logActivity = (date: string, name: string, calories: number) =>
  mcpCall<ActivityDay>("activity_log", { date, name, calories });

export const deleteActivity = (id: string) => mcpCall<{ deleted: number }>("activity_delete", { ids: [id] });

export const setActivitySettings = (settings: Partial<ActivitySettings>) =>
  mcpCall<ActivitySettings>("activity_settings_set", settings as Record<string, unknown>);

export interface StravaStatus {
  configured: boolean;
  connected: boolean;
  athlete_name: string | null;
  // null: imported data is kept for good.
  retention_days: number | null;
}

const postJson = <T>(path: string, body: unknown) =>
  apiCall<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const getStravaStatus = () => apiCall<StravaStatus>("/integrations/strava");

export const startStravaConnect = () => postJson<{ redirect_url: string }>("/integrations/strava/authorize", {});

export const completeStravaConnect = (code: string, state: string, scope: string) =>
  postJson<{ success: boolean }>("/integrations/strava/complete", { code, state, scope });

export const disconnectStrava = () => apiCall<{ success: boolean }>("/integrations/strava", { method: "DELETE" });

export const importStravaDay = (date: string) =>
  postJson<{ imported: number; without_calories: string[] }>("/integrations/strava/import", { date });
