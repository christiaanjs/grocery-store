import type { FoodLogEntry, FoodLogEntryData, IngredientMacros, IngredientMacrosData, MealIngredient, NutritionTotals, ToolDefinition, ToolResult } from "../../types.ts";
import {
  addFoodLogEntries,
  deleteFoodLogEntries,
  deleteIngredientMacros,
  getFoodLogEntries,
  getIngredientMacrosByName,
  getMealEntry,
  listIngredientMacros,
  upsertIngredientMacros,
} from "../../db/queries.ts";
import { resolveMealKey } from "./meals.ts";
import { loadTargets } from "./targets.ts";
import { isIsoDate } from "../../../types/dates.ts";
import { MEAL_SLOTS } from "../../../types/shared.ts";
import { convertQuantity } from "../../../types/units.ts";

function currentWeekStart(): string {
  const now = new Date();
  const dayOfWeek = now.getUTCDay(); // 0 = Sunday
  const daysToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(now);
  monday.setUTCDate(now.getUTCDate() + daysToMonday);
  return monday.toISOString().slice(0, 10);
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function parseDateRange(args: Record<string, unknown>): { date?: string; dateFrom: string; dateTo: string } {
  if (typeof args["date"] === "string") {
    return { date: args["date"], dateFrom: args["date"], dateTo: args["date"] };
  }
  if (typeof args["week_start"] === "string") {
    return { dateFrom: args["week_start"], dateTo: addDays(args["week_start"], 6) };
  }
  if (typeof args["date_from"] === "string" || typeof args["date_to"] === "string") {
    const weekStart = currentWeekStart();
    return {
      dateFrom: typeof args["date_from"] === "string" ? args["date_from"] : weekStart,
      dateTo: typeof args["date_to"] === "string" ? args["date_to"] : addDays(weekStart, 6),
    };
  }
  const today = new Date().toISOString().slice(0, 10);
  return { date: today, dateFrom: today, dateTo: today };
}

function toEntryData(row: FoodLogEntry): FoodLogEntryData {
  return {
    id: row.id,
    date: row.date,
    meal_category: row.meal_category,
    name: row.name,
    quantity: row.quantity,
    unit: row.unit,
    calories: row.calories,
    protein_g: row.protein_g,
    carbs_g: row.carbs_g,
    fat_g: row.fat_g,
    fiber_g: row.fiber_g,
    saturated_fat_g: row.saturated_fat_g,
    sodium_mg: row.sodium_mg,
    ...(row.missing_ingredients ? { missing_ingredients: JSON.parse(row.missing_ingredients) as string[] } : {}),
    ...(row.partial_fields ? { partial_fields: JSON.parse(row.partial_fields) as string[] } : {}),
  };
}

export function toMacrosData(row: IngredientMacros): IngredientMacrosData {
  return {
    name: row.name,
    serving_size: row.serving_size,
    serving_unit: row.serving_unit,
    calories: row.calories,
    protein_g: row.protein_g,
    carbs_g: row.carbs_g,
    fat_g: row.fat_g,
    fiber_g: row.fiber_g,
    saturated_fat_g: row.saturated_fat_g,
    sodium_mg: row.sodium_mg,
    ...(row.portion_size !== null ? { portion_size: row.portion_size, portion_unit: row.portion_unit ?? row.serving_unit } : {}),
    ...(row.unit_size !== null ? { unit_size: row.unit_size, unit_size_unit: row.unit_size_unit ?? "g" } : {}),
    ...(row.source !== null
      ? { source: row.source, source_ref: row.source_ref ?? undefined, source_label: row.source_label ?? undefined }
      : {}),
  };
}

// Distinguishes "key absent" (undefined — preserve the existing stored value on update)
// from "key explicitly null" (clear the stored value) from "key is a number" (set it).
// A present-but-wrong-typed value is treated as absent/preserve.
function optionalNumber(args: Record<string, unknown>, key: string): number | null | undefined {
  if (!(key in args)) return undefined;
  const value = args[key];
  if (value === null) return null;
  return typeof value === "number" ? value : undefined;
}

export function zeroTotals(): NutritionTotals {
  return { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, saturated_fat_g: 0, sodium_mg: 0 };
}

function sumTotals(entries: FoodLogEntryData[]): NutritionTotals {
  return entries.reduce((acc, e) => {
    acc.calories += e.calories;
    acc.protein_g += e.protein_g ?? 0;
    acc.carbs_g += e.carbs_g ?? 0;
    acc.fat_g += e.fat_g ?? 0;
    acc.fiber_g += e.fiber_g ?? 0;
    acc.saturated_fat_g += e.saturated_fat_g ?? 0;
    acc.sodium_mg += e.sodium_mg ?? 0;
    return acc;
  }, zeroTotals());
}

const TOTAL_FIELDS = Object.keys(zeroTotals()) as (keyof NutritionTotals)[];

// Which totals are only lower bounds, and because of which entries.
function incompleteTotals(entries: FoodLogEntryData[]): Partial<Record<keyof NutritionTotals, string[]>> {
  const result: Partial<Record<keyof NutritionTotals, string[]>> = {};
  for (const field of TOTAL_FIELDS) {
    const names = entries
      .filter((e) => e.missing_ingredients || e.partial_fields?.includes(field) || e[field] === null)
      .map((e) => e.name);
    if (names.length > 0) result[field] = names;
  }
  return result;
}

function summarise(entries: FoodLogEntryData[]) {
  const incomplete = incompleteTotals(entries);
  return {
    entries,
    totals: sumTotals(entries),
    ...(Object.keys(incomplete).length > 0 ? { incomplete } : {}),
  };
}

interface ParsedFoodLogEntry {
  mealCategory: string;
  name: string;
  quantity?: number;
  unit?: string;
  calories: number;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  fiberG: number | null;
  saturatedFatG: number | null;
  sodiumMg: number | null;
}

async function resolveEntry(
  db: D1Database,
  householdId: string,
  raw: Record<string, unknown>,
  index: number,
): Promise<{ entry: ParsedFoodLogEntry } | { error: string }> {
  if (typeof raw["name"] !== "string" || raw["name"].trim() === "") {
    return { error: `entries[${index}] is missing required field: name` };
  }
  const name = raw["name"];
  const mealCategory = typeof raw["meal_category"] === "string" && raw["meal_category"].trim() !== ""
    ? raw["meal_category"]
    : "other";
  const quantity = typeof raw["quantity"] === "number" ? raw["quantity"] : undefined;
  const unit = typeof raw["unit"] === "string" ? raw["unit"] : undefined;

  if (typeof raw["calories"] === "number") {
    return {
      entry: {
        mealCategory,
        name,
        quantity,
        unit,
        calories: raw["calories"],
        proteinG: typeof raw["protein_g"] === "number" ? raw["protein_g"] : null,
        carbsG: typeof raw["carbs_g"] === "number" ? raw["carbs_g"] : null,
        fatG: typeof raw["fat_g"] === "number" ? raw["fat_g"] : null,
        fiberG: typeof raw["fiber_g"] === "number" ? raw["fiber_g"] : null,
        saturatedFatG: typeof raw["saturated_fat_g"] === "number" ? raw["saturated_fat_g"] : null,
        sodiumMg: typeof raw["sodium_mg"] === "number" ? raw["sodium_mg"] : null,
      },
    };
  }

  // No explicit calories — look up stored macros for this ingredient and scale by quantity.
  const macros = await getIngredientMacrosByName(db, householdId, name);
  if (!macros) {
    return {
      error: `entries[${index}] ("${name}") has no calories and no stored macros were found — provide calories directly, or add it first via supermarket_macros_import or ingredient_macros_set`,
    };
  }
  // With no quantity, log the usual serving, or else the amount the values are for.
  let ratio = 1;
  let usual: { quantity: number; unit: string } | undefined;
  if (quantity === undefined && macros.portion_size !== null) {
    const portionUnit = macros.portion_unit ?? macros.serving_unit;
    const converted = convertQuantity(macros.portion_size, portionUnit, macros);
    if (converted !== null) {
      usual = { quantity: macros.portion_size, unit: portionUnit };
      ratio = converted / macros.serving_size;
    }
  }
  if (quantity !== undefined) {
    const converted = convertQuantity(quantity, unit, macros);
    if (converted === null) {
      return {
        error: `entries[${index}] ("${name}") has quantity in "${unit ?? "count"}" but stored macros are per "${macros.serving_unit}" — use a matching/convertible unit, set unit_size on the profile (the weight of one) with ingredient_macros_set, or provide calories directly`,
      };
    }
    ratio = converted / macros.serving_size;
  }
  return {
    entry: {
      mealCategory,
      name,
      quantity: quantity ?? usual?.quantity,
      unit: usual?.unit ?? unit ?? (quantity !== undefined ? undefined : macros.serving_unit),
      calories: macros.calories * ratio,
      proteinG: macros.protein_g !== null ? macros.protein_g * ratio : null,
      carbsG: macros.carbs_g !== null ? macros.carbs_g * ratio : null,
      fatG: macros.fat_g !== null ? macros.fat_g * ratio : null,
      fiberG: macros.fiber_g !== null ? macros.fiber_g * ratio : null,
      saturatedFatG: macros.saturated_fat_g !== null ? macros.saturated_fat_g * ratio : null,
      sodiumMg: macros.sodium_mg !== null ? macros.sodium_mg * ratio : null,
    },
  };
}

// Aggregates a saved meal's ingredient list into a single set of totals using stored
// ingredient_macros profiles, scaled by each ingredient's quantity. Ingredients with no
// stored macros are skipped and reported back so the caller can flag them as missing.
export async function computeMealNutrition(
  db: D1Database,
  householdId: string,
  ingredients: MealIngredient[],
): Promise<{ totals: NutritionTotals; found: Set<keyof NutritionTotals>; partial: (keyof NutritionTotals)[]; missing: string[] }> {
  const totals = zeroTotals();
  const found = new Set<keyof NutritionTotals>();
  const unknown = new Set<keyof NutritionTotals>();
  const missing: string[] = [];

  for (const ing of ingredients) {
    const macros = await getIngredientMacrosByName(db, householdId, ing.name);
    if (!macros) {
      missing.push(ing.name);
      continue;
    }
    // Assuming a whole serving here would count 100g of salt for an unmeasured pinch.
    if (ing.quantity === undefined) {
      missing.push(`${ing.name} (no quantity)`);
      continue;
    }
    const converted = convertQuantity(ing.quantity, ing.unit, macros);
    if (converted === null) {
      missing.push(`${ing.name} (unit mismatch: "${ing.unit || "count"}" vs. stored "${macros.serving_unit}")`);
      continue;
    }
    const ratio = converted / macros.serving_size;
    totals.calories += macros.calories * ratio;
    found.add("calories");
    for (const [field, value] of [
      ["protein_g", macros.protein_g],
      ["carbs_g", macros.carbs_g],
      ["fat_g", macros.fat_g],
      ["fiber_g", macros.fiber_g],
      ["saturated_fat_g", macros.saturated_fat_g],
      ["sodium_mg", macros.sodium_mg],
    ] as const) {
      if (value !== null) {
        totals[field] += value * ratio;
        found.add(field);
      } else {
        unknown.add(field);
      }
    }
  }

  // Fields only some ingredients had a value for.
  const partial = [...unknown].filter((field) => found.has(field));
  return { totals, found, partial, missing };
}

const MACRO_FIELD_SCHEMA = {
  protein_g: { type: "number", description: "Protein in grams." },
  carbs_g: { type: "number", description: "Carbohydrates in grams." },
  fat_g: { type: "number", description: "Total fat in grams." },
  fiber_g: { type: "number", description: "Dietary fiber in grams." },
  saturated_fat_g: { type: "number", description: "Saturated fat in grams." },
  sodium_mg: { type: "number", description: "Sodium in milligrams." },
};

export const NUTRITION_TOOLS: ToolDefinition[] = [
  {
    name: "ingredient_macros_set",
    description:
      "Store or update the calorie/macro profile for an ingredient, per a given serving size (e.g. 100g). Used to auto-calculate calories when logging that ingredient by quantity. When updating an existing profile, omitting an optional macro field leaves its stored value unchanged — pass it as null explicitly to clear it. Also how to add nutrition when a linked product lists none, e.g. fresh produce or meat.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Ingredient name (matches pantry/meal ingredient names)." },
        serving_size: { type: "number", description: "Amount the values below are for. Defaults to 100. See portion_size for the amount usually eaten." },
        serving_unit: { type: "string", description: "Unit for serving_size, e.g. 'g', 'ml', 'count'. Defaults to 'g'." },
        calories: { type: "number", description: "Calories per serving_size/serving_unit." },
        portion_size: { type: "number", description: "Amount usually eaten, used when logging without a quantity. Null clears it." },
        portion_unit: { type: "string", description: "Unit for portion_size. Defaults to serving_unit." },
        unit_size: { type: "number", description: "Size of one piece (e.g. 46 for an egg), so the ingredient can be logged by count or by weight. Null clears it." },
        unit_size_unit: { type: "string", enum: ["g", "ml"], description: "Unit for unit_size. Defaults to 'g'." },
        ...MACRO_FIELD_SCHEMA,
      },
      required: ["name", "calories"],
    },
  },
  {
    name: "ingredient_macros_list",
    description: "List stored calorie/macro profiles for all known ingredients.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ingredient_macros_delete",
    description: "Delete a stored ingredient macro profile by name.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Ingredient name to remove." } },
      required: ["name"],
    },
  },
  {
    name: "food_log_add",
    description:
      "Log ingredients and/or meals eaten on a given day, grouped flexibly by meal_category (e.g. breakfast, lunch, dinner, snack, or any custom label). For each entry, either provide calories (and optionally protein_g/carbs_g/fat_g/fiber_g/saturated_fat_g/sodium_mg) directly for a whole meal, or omit calories and provide quantity to auto-calculate from a stored ingredient_macros profile matching the entry's name.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "ISO date the food was eaten (e.g. '2026-05-07')." },
        entries: {
          type: "array",
          description: "Items eaten on this date.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Ingredient or meal name." },
              meal_category: { type: "string", description: "e.g. 'breakfast', 'lunch', 'dinner', 'snack'. Defaults to 'other'." },
              quantity: { type: "number", description: "Amount eaten. Combined with a stored ingredient_macros profile to compute calories if calories is omitted." },
              unit: { type: "string", description: "Unit for quantity, e.g. 'g', 'count'." },
              calories: { type: "number", description: "Total calories for this entry. If omitted, looked up from ingredient_macros by name + quantity." },
              ...MACRO_FIELD_SCHEMA,
            },
            required: ["name"],
          },
        },
      },
      required: ["date", "entries"],
    },
  },
  {
    name: "food_log_get",
    description:
      "Get logged food entries and daily calorie/macro totals. Use date for a single day, week_start for a Mon–Sun week, or date_from/date_to for an arbitrary range. Defaults to today. `incomplete` lists the totals that are only lower bounds, and the entries with unknown values.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "ISO date — returns just that day, including zero totals if nothing was logged." },
        week_start: { type: "string", description: "ISO Monday date — returns the full Mon–Sun week." },
        date_from: { type: "string", description: "Start of an arbitrary range (ISO date). Use with date_to." },
        date_to: { type: "string", description: "End of an arbitrary range (ISO date, inclusive). Use with date_from." },
      },
    },
  },
  {
    name: "food_log_delete",
    description: "Delete logged food entries, either by entry id or by clearing entire dates.",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, description: "Specific entry ids to delete." },
        dates: { type: "array", items: { type: "string" }, description: "ISO dates to clear entirely." },
      },
    },
  },
  {
    name: "food_log_log_meal",
    description:
      "Re-log a meal that's already planned or saved in the meal plan by computing its calories/macros from that meal's ingredient list and stored ingredient_macros profiles — avoids retyping a recipe's nutrition by hand. Ingredients with no stored macro profile are skipped and reported back as missing rather than failing the whole entry.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "ISO date of the planned/saved meal to source ingredients from (e.g. '2026-05-07')." },
        log_date: { type: "string", description: "ISO date to log the meal against. Defaults to the same date as `date`." },
        meal_category: { type: "string", description: "e.g. 'breakfast', 'lunch', 'dinner', 'snack'. Defaults to the meal's slot." },
        slot: {
          type: "string",
          enum: [...MEAL_SLOTS],
          description: "Which meal of the day. Defaults to the day's only meal, else dinner.",
        },
        portions: {
          type: "number",
          description: "Servings this person ate, default 1. The recipe's totals are divided by the meal's servings.",
        },
      },
      required: ["date"],
    },
  },
];

export async function handleNutritionTool(
  name: string,
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
): Promise<ToolResult> {
  switch (name) {
    case "ingredient_macros_set": {
      if (typeof args["name"] !== "string" || args["name"].trim() === "") {
        return { content: [{ type: "text", text: "name is required" }], isError: true };
      }
      if (typeof args["calories"] !== "number") {
        return { content: [{ type: "text", text: "calories is required" }], isError: true };
      }
      if (
        args["serving_size"] !== undefined &&
        (typeof args["serving_size"] !== "number" || !Number.isFinite(args["serving_size"]) || args["serving_size"] <= 0)
      ) {
        return { content: [{ type: "text", text: "serving_size must be a positive number" }], isError: true };
      }
      if (typeof args["unit_size"] === "number" && !(args["unit_size"] > 0)) {
        return { content: [{ type: "text", text: "unit_size must be a positive number" }], isError: true };
      }
      const portionUnit = typeof args["portion_unit"] === "string" && args["portion_unit"].trim() !== ""
        ? args["portion_unit"].trim()
        : undefined;
      if (typeof args["portion_size"] === "number") {
        if (!(args["portion_size"] > 0)) {
          return { content: [{ type: "text", text: "portion_size must be a positive number" }], isError: true };
        }
        // Check against the profile as it will be once saved.
        const before = await getIngredientMacrosByName(db, householdId, args["name"]);
        const servingUnit = typeof args["serving_unit"] === "string" ? args["serving_unit"] : before?.serving_unit ?? "g";
        const unitSize = optionalNumber(args, "unit_size");
        const after = {
          serving_unit: servingUnit,
          unit_size: unitSize !== undefined ? unitSize : before?.unit_size ?? null,
          unit_size_unit: args["unit_size_unit"] === "ml" ? "ml" : before?.unit_size_unit ?? "g",
        };
        const unit = portionUnit ?? before?.portion_unit ?? servingUnit;
        if (convertQuantity(args["portion_size"], unit, after) === null) {
          return {
            content: [{ type: "text", text: `A serving in "${unit}" can't be converted to "${servingUnit}"` }],
            isError: true,
          };
        }
      }
      const macros = await upsertIngredientMacros(db, householdId, {
        portionSize: optionalNumber(args, "portion_size"),
        portionUnit,
        name: args["name"],
        servingSize: typeof args["serving_size"] === "number" ? args["serving_size"] : undefined,
        servingUnit: typeof args["serving_unit"] === "string" ? args["serving_unit"] : undefined,
        calories: args["calories"],
        proteinG: optionalNumber(args, "protein_g"),
        carbsG: optionalNumber(args, "carbs_g"),
        fatG: optionalNumber(args, "fat_g"),
        fiberG: optionalNumber(args, "fiber_g"),
        saturatedFatG: optionalNumber(args, "saturated_fat_g"),
        sodiumMg: optionalNumber(args, "sodium_mg"),
        unitSize: optionalNumber(args, "unit_size"),
        unitSizeUnit: args["unit_size_unit"] === "ml" ? "ml" : undefined,
      });
      return { content: [{ type: "text", text: JSON.stringify(toMacrosData(macros), null, 2) }] };
    }

    case "ingredient_macros_list": {
      const rows = await listIngredientMacros(db, householdId);
      return { content: [{ type: "text", text: JSON.stringify(rows.map(toMacrosData), null, 2) }] };
    }

    case "ingredient_macros_delete": {
      if (typeof args["name"] !== "string") {
        return { content: [{ type: "text", text: "name is required" }], isError: true };
      }
      const deleted = await deleteIngredientMacros(db, householdId, args["name"]);
      return { content: [{ type: "text", text: JSON.stringify({ deleted }) }] };
    }

    case "food_log_add": {
      if (!isIsoDate(args["date"])) {
        return { content: [{ type: "text", text: "date is required, as a real date written YYYY-MM-DD" }], isError: true };
      }
      if (!Array.isArray(args["entries"]) || args["entries"].length === 0) {
        return { content: [{ type: "text", text: "entries must be a non-empty array" }], isError: true };
      }

      const rawEntries = args["entries"] as unknown[];
      const resolved = await Promise.all(
        rawEntries.map((e, i) =>
          resolveEntry(db, householdId, typeof e === "object" && e !== null ? (e as Record<string, unknown>) : {}, i),
        ),
      );

      const errors = resolved.filter((r): r is { error: string } => "error" in r);
      if (errors.length > 0) {
        return { content: [{ type: "text", text: errors.map((e) => e.error).join("; ") }], isError: true };
      }

      const parsed = resolved.map((r) => (r as { entry: ParsedFoodLogEntry }).entry);
      const saved = await addFoodLogEntries(
        db,
        householdId,
        parsed.map((e) => ({
          date: args["date"] as string,
          mealCategory: e.mealCategory,
          name: e.name,
          quantity: e.quantity,
          unit: e.unit,
          calories: e.calories,
          proteinG: e.proteinG,
          carbsG: e.carbsG,
          fatG: e.fatG,
          fiberG: e.fiberG,
          saturatedFatG: e.saturatedFatG,
          sodiumMg: e.sodiumMg,
        })),
      );

      const entries = saved.map(toEntryData);
      return {
        content: [{ type: "text", text: JSON.stringify({ date: args["date"], ...summarise(entries) }, null, 2) }],
      };
    }

    case "food_log_get": {
      const { date, dateFrom, dateTo } = parseDateRange(args);
      const rows = await getFoodLogEntries(db, householdId, dateFrom, dateTo);

      const byDate = new Map<string, FoodLogEntryData[]>();
      for (const row of rows) {
        const list = byDate.get(row.date) ?? [];
        list.push(toEntryData(row));
        byDate.set(row.date, list);
      }

      if (date !== undefined) {
        const entries = byDate.get(date) ?? [];
        return {
          content: [{ type: "text", text: JSON.stringify({ date, ...summarise(entries) }, null, 2) }],
        };
      }

      const days = [...byDate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([d, entries]) => ({ date: d, ...summarise(entries) }));

      return { content: [{ type: "text", text: JSON.stringify(days, null, 2) }] };
    }

    case "food_log_delete": {
      const ids = Array.isArray(args["ids"])
        ? (args["ids"] as unknown[]).filter((i): i is string => typeof i === "string")
        : undefined;
      const dates = Array.isArray(args["dates"])
        ? (args["dates"] as unknown[]).filter((d): d is string => typeof d === "string")
        : undefined;

      if ((!ids || ids.length === 0) && (!dates || dates.length === 0)) {
        return { content: [{ type: "text", text: "at least one of ids or dates is required" }], isError: true };
      }

      const deleted = await deleteFoodLogEntries(db, householdId, { ids, dates });
      return { content: [{ type: "text", text: JSON.stringify({ deleted }) }] };
    }

    case "food_log_log_meal": {
      if (typeof args["date"] !== "string") {
        return { content: [{ type: "text", text: "date is required" }], isError: true };
      }
      const key = await resolveMealKey(db, householdId, args["date"], args["slot"]);
      if (typeof key === "string") return { content: [{ type: "text", text: key }], isError: true };
      const meal = await getMealEntry(db, householdId, key);
      if (!meal) {
        return { content: [{ type: "text", text: `No planned ${key.slot} found for ${key.date}` }], isError: true };
      }
      const ingredients: MealIngredient[] = meal.ingredients ? JSON.parse(meal.ingredients) : [];
      if (ingredients.length === 0) {
        return {
          content: [{
            type: "text",
            text: `"${meal.name}" on ${args["date"]} has no ingredients to compute calories from — log it manually with food_log_add instead`,
          }],
          isError: true,
        };
      }

      const { totals, found, partial, missing } = await computeMealNutrition(db, householdId, ingredients);
      if (!found.has("calories")) {
        return {
          content: [{
            type: "text",
            text: `None of the ingredients in "${meal.name}" could be counted (${missing.join("; ")}) — add them via supermarket_macros_import or ingredient_macros_set first, or log this meal manually with food_log_add`,
          }],
          isError: true,
        };
      }

      const logDate = args["log_date"] ?? meal.date;
      if (!isIsoDate(logDate)) {
        return { content: [{ type: "text", text: "log_date must be a real date written YYYY-MM-DD" }], isError: true };
      }
      const mealCategory = typeof args["meal_category"] === "string" && args["meal_category"].trim() !== ""
        ? args["meal_category"]
        : meal.slot;
      const portions = args["portions"] ?? 1;
      if (typeof portions !== "number" || !(portions > 0)) {
        return { content: [{ type: "text", text: "portions must be a positive number" }], isError: true };
      }
      // The recipe is for several people; only this person's share is logged.
      const servings = meal.servings ?? (await loadTargets(db, householdId)).servings;
      const share = portions / (servings ?? 1);

      const saved = await addFoodLogEntries(db, householdId, [{
        date: logDate,
        mealCategory,
        name: meal.name,
        quantity: portions,
        unit: "serving",
        calories: totals.calories * share,
        proteinG: found.has("protein_g") ? totals.protein_g * share : null,
        carbsG: found.has("carbs_g") ? totals.carbs_g * share : null,
        fatG: found.has("fat_g") ? totals.fat_g * share : null,
        fiberG: found.has("fiber_g") ? totals.fiber_g * share : null,
        saturatedFatG: found.has("saturated_fat_g") ? totals.saturated_fat_g * share : null,
        sodiumMg: found.has("sodium_mg") ? totals.sodium_mg * share : null,
        missingIngredients: missing,
        partialFields: partial,
      }]);

      const entries = saved.map(toEntryData);
      const result: Record<string, unknown> = { date: logDate, ...summarise(entries) };
      if (missing.length > 0) result["missing_macros_for"] = missing;
      result["portion"] = servings === undefined
        ? "No servings saved for this meal, so the whole recipe counted as one serving — set servings with meal_plan_set if it feeds more"
        : `${portions} of ${servings} servings`;

      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }

    default:
      return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }
}
