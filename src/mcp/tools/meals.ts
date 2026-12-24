import type { Env, MealEntry, MealEntryData, MealIngredient, MealSlot, ToolDefinition, ToolResult } from "../../types.ts";
import {
  batchSetMealEntries,
  deleteMealEntries,
  getMealEntries,
  getMealEntry,
  moveMealEntry,
  type MealKey,
  type MealWrite,
} from "../../db/queries.ts";
import { MEAL_SLOTS } from "../../../types/shared.ts";
import { isIsoDate } from "../../../types/dates.ts";
import { UNIT_HINT, isKnownUnit } from "../../../types/units.ts";
import { deleteMealVector, getVectorizeBindings, upsertMealVector } from "../../vectorize.ts";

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

function parseDateRange(args: Record<string, unknown>): { dateFrom: string; dateTo: string } {
  if (typeof args["date"] === "string") {
    return { dateFrom: args["date"], dateTo: args["date"] };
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
  const weekStart = currentWeekStart();
  return { dateFrom: weekStart, dateTo: addDays(weekStart, 6) };
}

type MealSetAction = { action: "set" } & MealWrite;
type MealClearAction = { action: "clear"; date: string; slot?: MealSlot };
type MealAction = MealSetAction | MealClearAction;

/** undefined when not given, null when it isn't a slot. */
export function parseSlot(raw: unknown): MealSlot | undefined | null {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return MEAL_SLOTS.find((slot) => slot === text) ?? null;
}

export const SLOT_ERROR = `slot must be one of: ${MEAL_SLOTS.join(", ")}`;

/**
 * The meal a call without a slot means: the day's only meal, else its dinner.
 * Returns a message when that can't be decided.
 */
export async function resolveMealKey(
  db: D1Database,
  householdId: string,
  date: string,
  raw: unknown,
): Promise<MealKey | string> {
  if (!isIsoDate(date)) return "date must be a real date written YYYY-MM-DD";
  const slot = parseSlot(raw);
  if (slot === null) return SLOT_ERROR;
  if (slot) return { date, slot };
  const meals = await getMealEntries(db, householdId, date, date);
  if (meals.length === 1) return { date, slot: meals[0]!.slot };
  if (meals.length === 0 || meals.some((m) => m.slot === "dinner")) return { date, slot: "dinner" };
  return `${date} has several meals — pass slot (${meals.map((m) => m.slot).join(", ")})`;
}

export function unitError(ingredients: MealIngredient[]): string | undefined {
  const bad = ingredients.filter((i) => i.unit !== undefined && !isKnownUnit(i.unit));
  if (bad.length === 0) return undefined;
  return `Unrecognised unit on ${bad.map((i) => `${i.name} ("${i.unit}")`).join(", ")} — ${UNIT_HINT}`;
}

export function parseIngredients(raw: unknown): MealIngredient[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((i: unknown) => {
    if (typeof i !== "object" || i === null) return [];
    const ing = i as Record<string, unknown>;
    if (typeof ing["name"] !== "string") return [];
    const result: MealIngredient = { name: ing["name"] };
    if (typeof ing["quantity"] === "number") result.quantity = ing["quantity"];
    if (typeof ing["unit"] === "string") result.unit = ing["unit"];
    return [result];
  });
}

// Returns a message for an entry that can't be used.
function parseMealAction(raw: unknown): MealAction | string {
  if (typeof raw !== "object" || raw === null) return "is not an object";
  const obj = raw as Record<string, unknown>;
  const { date, name } = obj;
  if (date === undefined) return "is missing required field: date";
  if (!isIsoDate(date)) return `has an invalid date "${String(date)}" — use a real date written YYYY-MM-DD`;
  const slot = parseSlot(obj["slot"]);
  if (slot === null) return `: ${SLOT_ERROR}`;

  if (name === undefined || name === null) return { action: "clear", date, ...(slot ? { slot } : {}) };
  if (typeof name !== "string") return ": name must be a string";

  const entry: MealSetAction = { action: "set", date, slot: slot ?? "dinner", name };

  if (Array.isArray(obj["ingredients"])) {
    entry.ingredients = parseIngredients(obj["ingredients"]);
    const problem = unitError(entry.ingredients);
    if (problem) return `: ${problem}`;
  }

  if (Array.isArray(obj["steps"])) {
    entry.steps = obj["steps"].filter((s): s is string => typeof s === "string");
  }

  const servings = obj["servings"];
  if (servings === null) entry.servings = null;
  else if (servings !== undefined) {
    if (typeof servings !== "number" || !(servings > 0)) return ": servings must be a positive number";
    entry.servings = servings;
  }

  return entry;
}

export function toEntryData(row: MealEntry): MealEntryData {
  const data: MealEntryData = { date: row.date, slot: row.slot, name: row.name };
  if (row.servings !== null) data.servings = row.servings;
  if (row.ingredients) data.ingredients = JSON.parse(row.ingredients) as MealIngredient[];
  if (row.steps) data.steps = JSON.parse(row.steps) as string[];
  return data;
}

const SLOT_SCHEMA = { type: "string", enum: [...MEAL_SLOTS] };

export const MEAL_TOOLS: ToolDefinition[] = [
  {
    name: "meal_plan_get",
    description:
      "Get meal entries for a date range. Use week_start for a full Mon–Sun week, date for a single day, or date_from/date_to for an arbitrary range. Defaults to the current week.",
    inputSchema: {
      type: "object",
      properties: {
        week_start: {
          type: "string",
          description: "ISO Monday date — returns the full Mon–Sun week (e.g. '2026-05-04').",
        },
        date: {
          type: "string",
          description: "ISO date — returns just that day (e.g. '2026-05-07').",
        },
        date_from: {
          type: "string",
          description: "Start of an arbitrary range (ISO date). Use with date_to.",
        },
        date_to: {
          type: "string",
          description: "End of an arbitrary range (ISO date, inclusive). Use with date_from.",
        },
      },
    },
  },
  {
    name: "meal_plan_set",
    description:
      "Set, update, or clear meals. A day holds one meal per slot (breakfast, lunch, dinner, snack); slot defaults to dinner. Include name to add or update a meal: ingredients, steps and servings you leave out are kept (send [] to empty a list). Omit name to clear the slot, or the whole day when slot is omitted too. All changes are applied in one transaction. To move a meal, use meal_plan_move so its rating goes with it.",
    inputSchema: {
      type: "object",
      properties: {
        meals: {
          type: "array",
          description: "List of meal actions. Include name to upsert; omit name to clear.",
          items: {
            type: "object",
            properties: {
              date: { type: "string", description: "ISO date (e.g. '2026-05-07')." },
              slot: { ...SLOT_SCHEMA, description: "Which meal of the day. Defaults to dinner." },
              name: { type: "string", description: "Meal name. Omit to clear." },
              servings: {
                type: ["number", "null"],
                description: "People the recipe feeds; nutrition is divided by it. null clears it.",
              },
              ingredients: {
                type: "array",
                description: "Quantities are for the whole recipe.",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    quantity: { type: "number" },
                    unit: { type: "string", description: "g, kg, ml, l, tsp, tbsp, cup, count, clove, slice, can, pack, bunch…" },
                  },
                  required: ["name"],
                },
              },
              steps: {
                type: "array",
                items: { type: "string" },
              },
            },
            required: ["date"],
          },
        },
      },
      required: ["meals"],
    },
  },
  {
    name: "meal_plan_delete",
    description: "Delete meals on one or more dates: every meal on them, or one slot.",
    inputSchema: {
      type: "object",
      properties: {
        dates: {
          type: "array",
          items: { type: "string" },
          description: "ISO dates to delete (e.g. ['2026-05-07', '2026-05-08']).",
        },
        slot: { ...SLOT_SCHEMA, description: "Only delete this meal. Omit for the whole day." },
      },
      required: ["dates"],
    },
  },
  {
    name: "meal_plan_move",
    description:
      "Move a meal to another date or slot, keeping its recipe and rating. A meal already at the destination swaps places with it.",
    inputSchema: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "ISO date of the meal to move." },
        from_slot: { ...SLOT_SCHEMA, description: "Defaults to the day's only meal, else dinner." },
        to_date: { type: "string", description: "ISO date to move it to." },
        to_slot: { ...SLOT_SCHEMA, description: "Defaults to the slot it came from." },
      },
      required: ["from_date", "to_date"],
    },
  },
];

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

// Best-effort: a search index failure never fails the write.
async function updateVectors(env: Env, householdId: string, saved: MealEntry[], cleared: { date: string; slot?: MealSlot }[]) {
  const vb = getVectorizeBindings(env);
  if (!vb) return;
  // Clears first, so a slot that is cleared and rewritten in one call keeps its vector.
  const clears = await Promise.allSettled(cleared.map((key) => deleteMealVector(vb.index, householdId, key)));
  const writes = await Promise.allSettled(
    saved.map((meal) => upsertMealVector(vb.index, householdId, meal, vb.ai, meal.name, meal.ingredients, [])),
  );
  for (const r of [...clears, ...writes]) {
    if (r.status === "rejected") console.error("Failed to update meal vector:", r.reason);
  }
}

export async function handleMealTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  householdId: string,
): Promise<ToolResult> {
  switch (name) {
    case "meal_plan_get": {
      const { dateFrom, dateTo } = parseDateRange(args);
      const rows = await getMealEntries(env.DB, householdId, dateFrom, dateTo);
      if (rows.length === 0) {
        return { content: [{ type: "text", text: "[]" }] };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(rows.map(toEntryData), null, 2) }],
      };
    }

    case "meal_plan_set": {
      if (!Array.isArray(args["meals"]) || args["meals"].length === 0) {
        return fail("meals must be a non-empty array");
      }
      const parsed = (args["meals"] as unknown[]).map(parseMealAction);
      const invalid = parsed.findIndex((a) => typeof a === "string");
      if (invalid !== -1) {
        const problem = parsed[invalid] as string;
        return fail(`meals[${invalid}]${problem.startsWith(":") ? "" : " "}${problem}`);
      }
      const actions = parsed as MealAction[];
      const toSet = actions.filter((a): a is MealSetAction => a.action === "set");
      const toClear = actions.filter((a): a is MealClearAction => a.action === "clear");

      const saved = await batchSetMealEntries(env.DB, householdId, toSet, toClear);
      await updateVectors(env, householdId, saved, toClear);

      return {
        content: [{ type: "text", text: JSON.stringify(saved.map(toEntryData), null, 2) }],
      };
    }

    case "meal_plan_delete": {
      if (!Array.isArray(args["dates"]) || args["dates"].length === 0) {
        return fail("dates must be a non-empty array");
      }
      const slot = parseSlot(args["slot"]);
      if (slot === null) return fail(SLOT_ERROR);
      const dates = (args["dates"] as unknown[]).filter((d): d is string => typeof d === "string");
      const count = await deleteMealEntries(env.DB, householdId, dates, slot);
      await updateVectors(env, householdId, [], dates.map((date) => ({ date, slot })));
      return { content: [{ type: "text", text: JSON.stringify({ deleted: count }) }] };
    }

    case "meal_plan_move": {
      const fromDate = args["from_date"];
      const toDate = args["to_date"];
      if (!isIsoDate(fromDate) || !isIsoDate(toDate)) {
        return fail("from_date and to_date must be real dates written YYYY-MM-DD");
      }
      const from = await resolveMealKey(env.DB, householdId, fromDate, args["from_slot"]);
      if (typeof from === "string") return fail(from);
      const toSlot = parseSlot(args["to_slot"]);
      if (toSlot === null) return fail(SLOT_ERROR);
      const to = { date: toDate, slot: toSlot ?? from.slot };
      if (!(await moveMealEntry(env.DB, householdId, from, to))) {
        return fail(`No ${from.slot} planned for ${from.date}`);
      }
      const moved = (await Promise.all([to, from].map((key) => getMealEntry(env.DB, householdId, key)))).filter(
        (m, i): m is MealEntry => m !== null && (i === 0 || from.date !== to.date || from.slot !== to.slot),
      );
      await updateVectors(env, householdId, moved, [from, to]);
      return { content: [{ type: "text", text: JSON.stringify(moved.map(toEntryData), null, 2) }] };
    }

    default:
      return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }
}
