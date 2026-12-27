export interface User {
  id: string;
  email: string | null;
  household_id: string;
  created_at: number;
}

export interface Household {
  id: string;
  name: string;
  created_at: number;
}

export interface PantryItem {
  id: string;
  household_id: string;
  name: string;
  category: string | null;
  quantity: number | null;
  unit: string | null;
  in_stock: 0 | 1;
  keep_in_stock: 0 | 1;
  updated_at: number;
}

export interface MealIngredient {
  name: string;
  quantity?: number;
  unit?: string;
}

export const MEAL_SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];

// Shared between Worker and frontend — ingredients/steps are already parsed.
export interface MealEntryData {
  date: string;
  // Dinner when omitted.
  slot?: MealSlot;
  // People it feeds; the household default when omitted, and null clears it.
  servings?: number | null;
  name: string;
  ingredients?: MealIngredient[];
  steps?: string[];
}

export interface GroceryItem {
  name: string;
  quantity?: number;
  unit?: string;
  category: string | null;
  // Set when the pantry has some but not enough: `quantity` is then the shortfall.
  have?: number;
}

export interface NutrientRange {
  min?: number;
  max?: number;
}

export interface PlanTargets {
  // Per person per day.
  per_day: Partial<Record<keyof NutritionTotals, NutrientRange>>;
  budget_per_week?: number;
  // Per person per day before activity; activity calories are added on top.
  base_calories?: NutrientRange;
  // People a meal feeds unless the meal says otherwise.
  servings?: number;
}

export type TargetStatus = "below" | "within" | "above" | "unknown";

export interface PlanEvaluation {
  targets: PlanTargets;
  days: {
    date: string;
    meals: number;
    slots: MealSlot[];
    per_person: NutritionTotals;
    incomplete: (keyof NutritionTotals)[];
    against_targets: Partial<Record<keyof NutritionTotals, TargetStatus>>;
  }[];
  meals: {
    date: string;
    slot: MealSlot;
    name: string;
    servings: number;
    per_person: NutritionTotals;
    incomplete: (keyof NutritionTotals)[];
    not_counted: string[];
    ingredient_cost?: number;
    not_costed?: string[];
  }[];
  shopping:
    | { unavailable: string }
    | {
        store?: string;
        total: number;
        unpriced: string[];
        notes: string[];
        budget?: number;
        against_budget?: "over" | "within" | "unknown";
      };
  to_link: string[];
  assumed_in_pantry: string[];
}

export interface IngredientMacrosData {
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
  // Set only for profiles imported from a supermarket product.
  source?: string;
  source_ref?: string;
  source_label?: string;
  // Size of one piece, so counts and weights can be converted.
  unit_size?: number;
  unit_size_unit?: string;
  // The amount usually eaten: the default when logging.
  portion_size?: number;
  portion_unit?: string;
}

export interface FoodLogEntryData {
  id: string;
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
  // Set when logged from a meal that couldn't be fully counted.
  missing_ingredients?: string[];
  partial_fields?: string[];
}

export interface NutritionTotals {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  saturated_fat_g: number;
  sodium_mg: number;
}

export interface SupermarketProduct {
  product_id: string;
  url: string;
  name?: string;
  brand?: string;
  size?: string;
  price?: number;
  regular_price?: number;
  card_required?: boolean;
  multi_buy?: string;
  sold_by: "each" | "kg";
}

export interface PricedGroceryItem {
  name: string;
  quantity?: number;
  unit?: string;
  have?: number;
  // When the price was fetched, set only if it is more than a day old.
  price_as_of?: string;
  // Absent when no product is linked to this ingredient.
  product?: { product_id: string; label: string; url: string; size?: string };
  price?: number;
  regular_price?: number;
  card_required?: boolean;
  multi_buy?: string;
  sold_by?: "each" | "kg";
  packs?: number;
  kg?: number;
  cost?: number;
  note?: string;
}

export interface GroceryPricing {
  store: string | undefined;
  items: PricedGroceryItem[];
  total: number;
  priced: number;
}

export interface IngredientDetail {
  name: string;
  aliases: string[];
  pantry: { name: string; in_stock: boolean; quantity: number | null; unit: string | null }[];
  nutrition: IngredientMacrosData | null;
  // The linked supermarket product; price fields are absent when it couldn't be priced.
  product: (Partial<SupermarketProduct> & { product_id: string; label: string; url: string; store?: string; has_nutrition?: boolean }) | null;
  price_note?: string;
}

export interface ActivityEntry {
  id: string;
  date: string;
  source: "manual" | "strava";
  name: string;
  calories: number;
}

export interface ActivitySettings {
  // Share of activity calories eaten back, 0 to 1.
  calorie_share: number;
  // Compare against base calories plus activity instead of the fixed target.
  use_base_target: boolean;
}

export const DEFAULT_ACTIVITY_SETTINGS: ActivitySettings = { calorie_share: 0.5, use_base_target: false };

export interface ActivityDay extends ActivitySettings {
  date: string;
  entries: ActivityEntry[];
  activity_calories: number;
  eaten_back: number;
  // Both absent until a base target is set.
  base_calories?: NutrientRange;
  calorie_target?: NutrientRange;
}
