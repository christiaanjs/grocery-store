// Judges a meal plan, saved or drafted, against nutrition targets and a budget.
import type {
  MealEntry,
  MealIngredient,
  MealSlot,
  NutrientRange,
  NutritionTotals,
  PlanEvaluation,
  ToolDefinition,
  ToolResult,
} from "../../types.ts";
import {
  getMealEntries,
  listIngredientMacros,
  listIngredientProducts,
  listPantryItems,
  loadIngredientNames,
  setPreference,
} from "../../db/queries.ts";
import { buildGroceryList } from "./grocery.ts";
import { SLOT_ERROR, parseIngredients, parseSlot, unitError } from "./meals.ts";
import { TARGETS_KEY, loadTargets } from "./targets.ts";
import { isIsoDate } from "../../../types/dates.ts";
import { MEAL_SLOTS } from "../../../types/shared.ts";
import { computeMealNutrition, zeroTotals } from "./nutrition.ts";
import { savedStore } from "./supermarket.ts";
import { DEFAULT_PROVIDER_ID, PROVIDERS, getProvider } from "../../supermarkets/index.ts";
import { estimatePurchase, pieceSize, usedCost } from "../../supermarkets/pricing.ts";
import type { ProductDetail, SupermarketProvider } from "../../supermarkets/types.ts";

const FIELDS = Object.keys(zeroTotals()) as (keyof NutritionTotals)[];
const MAX_MEALS = 31;
// One request per product; Workers cap requests per invocation.
const MAX_PRICE_LOOKUPS = 40;
const PRICE_LOOKUP_BATCH = 6;

interface PlanMeal {
  date: string;
  slot: MealSlot;
  name: string;
  ingredients: MealIngredient[];
  servings: number;
}

const RANGE_SCHEMA = {
  type: ["object", "null"],
  properties: { min: { type: "number" }, max: { type: "number" } },
};

export const PLAN_TOOLS: ToolDefinition[] = [
  {
    name: "plan_targets_set",
    description:
      "Save the household's nutrition targets (per person per day) and weekly grocery budget, which meal_plan_evaluate compares plans against. Only the values given change; null clears one.",
    inputSchema: {
      type: "object",
      properties: {
        per_day: {
          type: "object",
          description: "e.g. {\"calories\": {\"min\": 1800, \"max\": 2200}, \"protein_g\": {\"min\": 100}}",
          properties: Object.fromEntries(FIELDS.map((f) => [f, RANGE_SCHEMA])),
        },
        budget_per_week: { type: ["number", "null"], description: "Household grocery budget in dollars." },
        servings: { type: ["number", "null"], description: "People a meal feeds unless the meal says otherwise." },
      },
    },
  },
  {
    name: "meal_plan_evaluate",
    description:
      "Cost and nutrition of a meal plan against the saved targets. Pass meals to try a draft without saving it (several meals per day are fine), or a date range to check the saved plan. Nutrition is per person and covers only the meals listed. Values marked incomplete are lower bounds; fill the gaps before relying on them.",
    inputSchema: {
      type: "object",
      properties: {
        meals: {
          type: "array",
          description: "Draft meals. Omit to evaluate the saved plan.",
          items: {
            type: "object",
            properties: {
              date: { type: "string", description: "ISO date." },
              slot: { type: "string", enum: [...MEAL_SLOTS], description: "Defaults to dinner." },
              name: { type: "string" },
              ingredients: {
                type: "array",
                items: {
                  type: "object",
                  properties: { name: { type: "string" }, quantity: { type: "number" }, unit: { type: "string" } },
                  required: ["name"],
                },
              },
              servings: { type: "number", description: "People this meal feeds. Defaults to the top-level servings." },
            },
            required: ["date", "name", "ingredients"],
          },
        },
        date_from: { type: "string", description: "Saved plan: first date. Defaults to today." },
        date_to: { type: "string", description: "Saved plan: last date. Defaults to six days after date_from." },
        servings: { type: "number", description: "People a meal feeds when it doesn't say. Defaults to the saved servings, else 1." },
        provider: { type: "string", enum: PROVIDERS.map((p) => p.id), description: "Supermarket chain to price with." },
      },
    },
  },
];

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

const round = (n: number) => Math.round(n * 10) / 10;
const cents = (n: number) => Math.round(n * 100) / 100;
const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

async function setTargets(args: Record<string, unknown>, db: D1Database, householdId: string): Promise<ToolResult> {
  const targets = await loadTargets(db, householdId);
  const perDay = args["per_day"];
  if (typeof perDay === "object" && perDay !== null) {
    for (const [key, value] of Object.entries(perDay as Record<string, unknown>)) {
      const field = FIELDS.find((f) => f === key);
      if (!field) return fail(`Unknown nutrient "${key}" — use one of: ${FIELDS.join(", ")}`);
      if (value === null) {
        delete targets.per_day[field];
        continue;
      }
      const { min, max } = (value ?? {}) as Record<string, unknown>;
      const range: NutrientRange = {
        ...(typeof min === "number" ? { min } : {}),
        ...(typeof max === "number" ? { max } : {}),
      };
      if (range.min === undefined && range.max === undefined) return fail(`${key} needs a min or a max`);
      if (range.min !== undefined && range.max !== undefined && range.min > range.max) {
        return fail(`${key}: min is greater than max`);
      }
      targets.per_day[field] = range;
    }
  }
  if (args["budget_per_week"] === null) delete targets.budget_per_week;
  else if (positive(args["budget_per_week"])) targets.budget_per_week = positive(args["budget_per_week"]);
  if (args["servings"] === null) delete targets.servings;
  else if (positive(args["servings"])) targets.servings = positive(args["servings"]);
  await setPreference(db, householdId, TARGETS_KEY, JSON.stringify(targets), "Used by meal_plan_evaluate");
  return json(targets);
}

async function loadMeals(
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
  defaultServings: number,
): Promise<PlanMeal[] | string> {
  const servings = positive(args["servings"]) ?? defaultServings;
  if (Array.isArray(args["meals"])) {
    const meals: PlanMeal[] = [];
    for (const [i, raw] of (args["meals"] as unknown[]).entries()) {
      const meal = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      const { date, name } = meal;
      if (!isIsoDate(date) || typeof name !== "string") return `meals[${i}] needs a date (YYYY-MM-DD) and a name`;
      const slot = parseSlot(meal["slot"]);
      if (slot === null) return `meals[${i}]: ${SLOT_ERROR}`;
      const ingredients = parseIngredients(meal["ingredients"]);
      const problem = unitError(ingredients);
      if (problem) return `meals[${i}]: ${problem}`;
      meals.push({
        date,
        slot: slot ?? "dinner",
        name,
        ingredients,
        servings: positive(meal["servings"]) ?? servings,
      });
    }
    return meals;
  }
  const from = args["date_from"] ?? new Date().toISOString().slice(0, 10);
  if (!isIsoDate(from)) return "date_from must be an ISO date";
  let to = args["date_to"];
  if (to === undefined) {
    const end = new Date(`${from}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 6);
    to = end.toISOString().slice(0, 10);
  }
  if (!isIsoDate(to)) return "date_to must be an ISO date";
  const rows = await getMealEntries(db, householdId, from, to);
  return rows.map((row) => ({
    date: row.date,
    slot: row.slot,
    name: row.name,
    ingredients: row.ingredients ? (JSON.parse(row.ingredients) as MealIngredient[]) : [],
    servings: row.servings ?? servings,
  }));
}

async function lookupProducts(
  provider: SupermarketProvider,
  storeId: string,
  productIds: string[],
): Promise<Map<string, ProductDetail>> {
  const found = new Map<string, ProductDetail>();
  const wanted = productIds.slice(0, MAX_PRICE_LOOKUPS);
  for (let i = 0; i < wanted.length; i += PRICE_LOOKUP_BATCH) {
    const batch = wanted.slice(i, i + PRICE_LOOKUP_BATCH);
    const before = found.size;
    await Promise.all(
      batch.map(async (id) => {
        try {
          found.set(id, await provider.getProduct(storeId, id));
        } catch (error) {
          console.error("Price lookup failed", { productId: id, error });
        }
      }),
    );
    // A whole batch failing means the chain isn't answering: report nutrition without prices.
    if (batch.length === PRICE_LOOKUP_BATCH && found.size === before) break;
  }
  return found;
}

// Per person for one meal. A field is incomplete when the sum is only a lower bound.
async function mealNutrition(db: D1Database, householdId: string, meal: PlanMeal) {
  const { totals, found, partial, missing } = await computeMealNutrition(db, householdId, meal.ingredients);
  const everything = missing.length > 0 || meal.ingredients.length === 0;
  const incomplete = FIELDS.filter((f) => everything || !found.has(f) || partial.includes(f));
  const perServing = zeroTotals();
  for (const f of FIELDS) perServing[f] = totals[f] / meal.servings;
  return { perServing, incomplete, missing };
}

// "unknown" when the missing values could change the answer.
function judge(value: number, { min, max }: NutrientRange, complete: boolean): "below" | "within" | "above" | "unknown" {
  if (max !== undefined && value > max) return "above";
  if (complete) return min !== undefined && value < min ? "below" : "within";
  return max === undefined && min !== undefined && value >= min ? "within" : "unknown";
}

const rounded = (totals: NutritionTotals) =>
  Object.fromEntries(FIELDS.map((f) => [f, round(totals[f])])) as unknown as NutritionTotals;

async function evaluate(args: Record<string, unknown>, db: D1Database, householdId: string): Promise<ToolResult> {
  const providerId = args["provider"] ?? DEFAULT_PROVIDER_ID;
  const provider = typeof providerId === "string" ? getProvider(providerId) : undefined;
  if (!provider) return fail(`Unknown provider — use one of: ${PROVIDERS.map((p) => p.id).join(", ")}`);

  const targets = await loadTargets(db, householdId);
  const meals = await loadMeals(args, db, householdId, targets.servings ?? 1);
  if (typeof meals === "string") return fail(meals);
  if (meals.length === 0) return fail("No meals to evaluate — pass meals, or a date range that has a saved plan");
  if (meals.length > MAX_MEALS) return fail(`At most ${MAX_MEALS} meals at a time`);

  const [pantry, links, store, known, profiles] = await Promise.all([
    listPantryItems(db, householdId),
    listIngredientProducts(db, householdId, provider.id),
    savedStore(db, householdId, provider),
    loadIngredientNames(db, householdId),
    listIngredientMacros(db, householdId),
  ]);
  const pieceFor = (ingredient: string) => pieceSize(known.pick(ingredient, profiles, (p) => p.name));
  // One entry per ingredient, however many names the plan uses for it.
  const names = [...new Map(meals.flatMap((m) => m.ingredients.map((i) => [known.key(i.name), known.display(i.name)]))).values()];
  const linkFor = (ingredient: string) => known.pick(ingredient, links, (l) => l.name)?.product_id;
  const productIds = [...new Set(names.flatMap((n) => linkFor(n) ?? []))];
  const products = store ? await lookupProducts(provider, store.id, productIds) : new Map<string, ProductDetail>();
  const productFor = (ingredient: string) => products.get(linkFor(ingredient) ?? "");

  const mealResults: {
    meal: PlanMeal;
    nutrition: Awaited<ReturnType<typeof mealNutrition>>;
    cost: number;
    uncosted: string[];
  }[] = [];
  for (const meal of meals) {
    const nutrition = await mealNutrition(db, householdId, meal);
    let cost = 0;
    const uncosted: string[] = [];
    for (const ingredient of meal.ingredients) {
      const product = productFor(ingredient.name);
      const used = product ? usedCost(ingredient, product, pieceFor(ingredient.name)) : undefined;
      if (used === undefined) uncosted.push(ingredient.name);
      else cost += used;
    }
    mealResults.push({ meal, nutrition, cost, uncosted });
  }

  const dates = [...new Set(meals.map((m) => m.date))].sort();
  const days = dates.map((date) => {
    const onDay = mealResults
      .filter((r) => r.meal.date === date)
      .sort((a, b) => MEAL_SLOTS.indexOf(a.meal.slot) - MEAL_SLOTS.indexOf(b.meal.slot));
    const totals = zeroTotals();
    for (const r of onDay) for (const f of FIELDS) totals[f] += r.nutrition.perServing[f];
    const incomplete = FIELDS.filter((f) => onDay.some((r) => r.nutrition.incomplete.includes(f)));
    const against = Object.fromEntries(
      FIELDS.flatMap((f) => {
        const range = targets.per_day[f];
        return range ? [[f, judge(totals[f], range, !incomplete.includes(f))]] : [];
      }),
    );
    return { date, meals: onDay.length, slots: onDay.map((r) => r.meal.slot), per_person: rounded(totals), incomplete, against_targets: against };
  });

  // What has to be bought: the plan's ingredients, minus what the pantry has in stock.
  const entries: MealEntry[] = meals.map((m, i) => ({
    id: String(i),
    household_id: householdId,
    date: m.date,
    slot: m.slot,
    name: m.name,
    ingredients: JSON.stringify(m.ingredients),
    steps: null,
    servings: m.servings,
    created_at: 0,
  }));
  const list = buildGroceryList(entries, pantry, { includeKeepInStock: false, names: known });
  let total = 0;
  const unpriced: string[] = [];
  const notes: string[] = [];
  for (const item of list) {
    const product = productFor(item.name);
    const purchase = product ? estimatePurchase(item, product, pieceFor(item.name)) : undefined;
    if (purchase?.cost === undefined) unpriced.push(item.name);
    else {
      total += purchase.cost;
      if (purchase.note) notes.push(`${item.name}: ${purchase.note}`);
    }
  }
  const spanDays = (Date.parse(dates[dates.length - 1]!) - Date.parse(dates[0]!)) / 86_400_000 + 1;
  const budget =
    targets.budget_per_week === undefined ? undefined : cents(targets.budget_per_week * Math.max(1, spanDays / 7));
  const inPantry = new Set(pantry.filter((p) => p.in_stock === 1).map((p) => known.key(p.name)));

  const result: PlanEvaluation = {
    targets,
    days,
    meals: mealResults.map((r) => ({
      date: r.meal.date,
      slot: r.meal.slot,
      name: r.meal.name,
      servings: r.meal.servings,
      per_person: rounded(r.nutrition.perServing),
      incomplete: r.nutrition.incomplete,
      not_counted: r.nutrition.missing,
      ...(store ? { ingredient_cost: cents(r.cost), not_costed: r.uncosted } : {}),
    })),
    shopping: store
      ? {
          store: store.name,
          total: cents(total),
          unpriced,
          notes,
          ...(budget === undefined
            ? {}
            : { budget, against_budget: total > budget ? ("over" as const) : unpriced.length > 0 ? ("unknown" as const) : ("within" as const) }),
        }
      : { unavailable: `No ${provider.name} store selected` },
    to_link: names.filter((n) => !linkFor(n)),
    assumed_in_pantry: names.filter((n) => inPantry.has(known.key(n))),
  };
  return json(result);
}

export async function handlePlanTool(
  name: string,
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
): Promise<ToolResult> {
  if (name === "plan_targets_set") return setTargets(args, db, householdId);
  return evaluate(args, db, householdId);
}
