import type { GroceryItem, MealIngredient } from "../../../types/shared.ts";
import type { MealEntry, PantryItem, ToolDefinition, ToolResult } from "../../types.ts";
import { getMealEntries, listPantryItems, loadIngredientNames } from "../../db/queries.ts";
import { IngredientNames } from "../../../types/ingredients.ts";
import { toBaseAmount } from "../../../types/units.ts";

function currentWeekStart(): string {
  const now = new Date();
  const dayOfWeek = now.getUTCDay();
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

interface Need {
  name: string;
  totals: Map<string, { value: number; unit?: string; factor: number }>;
}

const amountIn = (base: number, factor: number) => Math.round((base / factor) * 100) / 100;

export function buildGroceryList(
  meals: MealEntry[],
  pantry: PantryItem[],
  opts: { includeKeepInStock?: boolean; names?: IngredientNames } = {},
): GroceryItem[] {
  const names = opts.names ?? new IngredientNames();
  const pantryMap = new Map<string, PantryItem>();
  for (const p of pantry) {
    // Under several names, the in-stock entry is the one that counts.
    const key = names.key(p.name);
    if (!pantryMap.has(key) || p.in_stock === 1) pantryMap.set(key, p);
  }

  // Total each ingredient across meals, converting within a unit family.
  const needs = new Map<string, Need>();
  for (const meal of meals) {
    const ingredients: MealIngredient[] = meal.ingredients
      ? (JSON.parse(meal.ingredients) as MealIngredient[])
      : [];
    for (const ing of ingredients) {
      const key = names.key(ing.name);
      let need = needs.get(key);
      if (!need) needs.set(key, (need = { name: names.display(ing.name), totals: new Map() }));
      if (ing.quantity === undefined) continue;
      const amount = toBaseAmount(ing.quantity, ing.unit);
      const unit = (ing.unit ?? "").toLowerCase();
      // An unrecognised unit only adds up with itself.
      const kind = amount?.kind ?? `unit:${unit}`;
      const total = need.totals.get(kind);
      if (!total) {
        need.totals.set(kind, { value: amount?.value ?? ing.quantity, unit: ing.unit, factor: amount?.factor ?? 1 });
      } else {
        total.value += amount?.value ?? ing.quantity;
        if ((total.unit ?? "").toLowerCase() !== unit) {
          // Mixed spellings ("g" and "kg") are reported in the base unit.
          total.unit = kind === "g" || kind === "ml" || kind === "count" ? kind : total.unit;
          total.factor = 1;
        }
      }
    }
  }

  const byName = new Map<string, GroceryItem>();
  for (const [key, need] of needs) {
    const pantryItem = pantryMap.get(key);
    // Amounts in different families ("200 g" and "2 count") can't be added up.
    const [kind, total] = need.totals.size === 1 ? [...need.totals][0]! : [undefined, undefined];
    const item: GroceryItem = { name: need.name, category: pantryItem?.category ?? null };
    if (total) {
      item.quantity = amountIn(total.value, total.factor);
      item.unit = total.unit;
    }
    if (pantryItem?.in_stock === 1) {
      // In stock is enough, unless the pantry's own quantity shows it falls short.
      const have = pantryItem.quantity === null ? null : toBaseAmount(pantryItem.quantity, pantryItem.unit);
      if (!total || !have || have.kind !== kind || total.value - have.value < 1e-9) continue;
      item.quantity = amountIn(total.value - have.value, total.factor);
      item.have = amountIn(have.value, total.factor);
    }
    byName.set(key, item);
  }

  // Add pantry items marked keep-in-stock that are currently out of stock
  if (opts.includeKeepInStock !== false) {
    for (const p of pantry) {
      if (p.keep_in_stock === 1 && p.in_stock === 0) {
        const key = names.key(p.name);
        if (!byName.has(key)) {
          byName.set(key, { name: names.display(p.name), category: p.category });
        }
      }
    }
  }

  return [...byName.values()].sort((a, b) => {
    const catCmp = (a.category ?? "").localeCompare(b.category ?? "");
    if (catCmp !== 0) return catCmp;
    return a.name.localeCompare(b.name);
  });
}

export const GROCERY_RANGE_SCHEMA = {
  date_from: {
    type: "string",
    description: "Start of date range (ISO date, inclusive). Defaults to this Monday.",
  },
  date_to: {
    type: "string",
    description: "End of date range (ISO date, inclusive). Defaults to this Sunday.",
  },
  include_keep_in_stock: {
    type: "boolean",
    description: "Include out-of-stock pantry items marked as keep-in-stock. Defaults to true.",
  },
};

export async function loadGroceryList(
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
): Promise<GroceryItem[]> {
  const weekStart = currentWeekStart();
  const dateFrom = typeof args["date_from"] === "string" ? args["date_from"] : weekStart;
  const dateTo = typeof args["date_to"] === "string" ? args["date_to"] : addDays(weekStart, 6);
  const includeKeepInStock = args["include_keep_in_stock"] !== false;

  const [meals, pantry, names] = await Promise.all([
    getMealEntries(db, householdId, dateFrom, dateTo),
    listPantryItems(db, householdId),
    loadIngredientNames(db, householdId),
  ]);

  return buildGroceryList(meals, pantry, { includeKeepInStock, names });
}

export const GROCERY_TOOLS: ToolDefinition[] = [
  {
    name: "grocery_list",
    description:
      "Returns ingredients needed for planned meals that are missing, out of stock or short (the pantry quantity is less than needed: `quantity` is then the shortfall and `have` the amount in stock), plus pantry items marked as keep-in-stock that are currently out of stock. Aggregates quantities across meals. Defaults to the current week.",
    inputSchema: {
      type: "object",
      properties: GROCERY_RANGE_SCHEMA,
    },
  },
];

export async function handleGroceryTool(
  name: string,
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
): Promise<ToolResult> {
  if (name !== "grocery_list") {
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }

  const items = await loadGroceryList(args, db, householdId);
  return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] };
}
