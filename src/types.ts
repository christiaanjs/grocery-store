import type { MealSlot } from "../types/shared.ts";

export type {
  User,
  Household,
  PantryItem,
  MealIngredient,
  MealEntryData,
  IngredientMacrosData,
  FoodLogEntryData,
  NutritionTotals,
  MealSlot,
  PlanTargets,
  PlanEvaluation,
  NutrientRange,
} from "../types/shared.ts";

// Maps directly to the meal_entries D1 row — ingredients/steps are raw JSON strings.
export interface MealEntry {
  id: string;
  household_id: string;
  date: string;
  slot: MealSlot;
  name: string;
  ingredients: string | null;
  steps: string | null;
  servings: number | null;
  created_at: number;
}

// Worker environment bindings
export interface Env {
  DB: D1Database;
  AI?: Ai;
  MEAL_EMBEDDINGS?: VectorizeIndex;
  DEV_TOKEN: string;
  DEV_USER_ID: string;
  ENABLE_OAUTH: string;
  ENABLE_DEV_AUTH: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  JWT_SECRET: string;
  INTEGRATION_SECRET: string;
  // The deployment's Strava API app; the integration is off without it.
  STRAVA_CLIENT_ID?: string;
  STRAVA_CLIENT_SECRET?: string;
  // Days imported Strava data is kept; "0" keeps it for good. Defaults to 7.
  STRAVA_DATA_RETENTION_DAYS?: string;
  ALLOWED_ORIGIN: string;
  ALLOW_ORIGIN_SUBDOMAINS: string;
  DEFAULT_OAUTH_PROVIDER?: string;
  // "false" prices products one request at a time instead of in one batch.
  PRICE_BATCH_LOOKUP?: string;
}

export interface Preference {
  id: string;
  household_id: string;
  key: string;
  value: string;
  notes: string | null;
  updated_at: number;
}

export interface PreferenceHistory {
  id: string;
  household_id: string;
  preference_key: string;
  old_value: string | null;
  new_value: string | null;
  changed_at: number;
}

export interface IngredientMacros {
  id: string;
  household_id: string;
  name: string;
  serving_size: number;
  serving_unit: string;
  calories: number;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  saturated_fat_g: number | null;
  sodium_mg: number | null;
  updated_at: number;
  source: string | null;
  source_ref: string | null;
  source_label: string | null;
  unit_size: number | null;
  unit_size_unit: string | null;
  portion_size: number | null;
  portion_unit: string | null;
}

export interface FoodLogEntry {
  id: string;
  household_id: string;
  date: string;
  meal_category: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  calories: number;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  saturated_fat_g: number | null;
  sodium_mg: number | null;
  created_at: number;
  missing_ingredients: string | null; // JSON-encoded string[]
  partial_fields: string | null;      // JSON-encoded string[]
}

export interface MealFeedback {
  id: string;
  household_id: string;
  date: string;
  slot: MealSlot;
  rating: number | null;
  notes: string | null;
  tags: string | null;          // JSON-encoded string[]
  meal_snapshot: string | null; // JSON snapshot of meal at feedback creation time
  created_at: number;
  updated_at: number;
}

// ── MCP protocol types ───────────────────────────────────────────────────

export interface McpRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: unknown;
}

export type McpResponse = McpSuccessResponse | McpErrorResponse;

export interface McpSuccessResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
}

export interface McpErrorResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}
