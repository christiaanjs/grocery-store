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

// Shared between Worker and frontend — ingredients/steps are already parsed.
export interface MealEntryData {
  date: string;
  name: string;
  ingredients?: MealIngredient[];
  steps?: string[];
}

export interface GroceryItem {
  name: string;
  quantity?: number;
  unit?: string;
  category: string | null;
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
