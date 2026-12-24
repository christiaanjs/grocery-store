import type { GroceryItem, MealIngredient } from "../../../types/shared.ts";
import type { MealEntry, PantryItem, ToolDefinition, ToolResult } from "../../types.ts";
import { getMealEntries, listPantryItems, loadIngredientNames } from "../../db/queries.ts";
import { IngredientNames } from "../../../types/ingredients.ts";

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

  // Pass 1: aggregate quantities for same name + same unit across all meals
  const byNameUnit = new Map<string, GroceryItem>();
  for (const meal of meals) {
    const ingredients: MealIngredient[] = meal.ingredients
      ? (JSON.parse(meal.ingredients) as MealIngredient[])
      : [];
    for (const ing of ingredients) {
      const key = `${names.key(ing.name)}|${(ing.unit ?? "").toLowerCase()}`;
      const existing = byNameUnit.get(key);
      if (existing) {
        if (ing.quantity !== undefined) {
          existing.quantity = (existing.quantity ?? 0) + ing.quantity;
        }
      } else {
        const pantryItem = pantryMap.get(names.key(ing.name));
        byNameUnit.set(key, {
          name: names.display(ing.name),
          quantity: ing.quantity,
          unit: ing.unit,
          category: pantryItem?.category ?? null,
        });
      }
    }
  }

  // Pass 2: merge entries with the same name but different units by dropping
  // quantity/unit (we can't meaningfully add e.g. "200 ml" and "1 cup")
  const byName = new Map<string, GroceryItem>();
  for (const item of byNameUnit.values()) {
    const key = names.key(item.name);
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, { ...item });
    } else {
      existing.quantity = undefined;
      existing.unit = undefined;
    }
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

  // Keep only items that are absent from the pantry or out of stock
  return [...byName.values()]
    .filter(ing => {
      const p = pantryMap.get(names.key(ing.name));
      return !p || p.in_stock === 0;
    })
    .sort((a, b) => {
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
      "Returns ingredients needed for planned meals that are missing or out of stock, plus pantry items marked as keep-in-stock that are currently out of stock. Aggregates quantities across meals. Defaults to the current week.",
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
