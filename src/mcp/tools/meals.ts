import type { Env, MealEntryData, MealIngredient, ToolDefinition, ToolResult } from "../../types.ts";
import { batchSetMealEntries, deleteMealEntries, getMealEntries } from "../../db/queries.ts";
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

type MealSetAction = { action: "set"; date: string; name: string; ingredients?: MealIngredient[]; steps?: string[] };
type MealClearAction = { action: "clear"; date: string };
type MealAction = MealSetAction | MealClearAction;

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

function parseMealAction(raw: unknown): MealAction | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj["date"] !== "string") return null;

  if (obj["name"] === undefined || obj["name"] === null) {
    return { action: "clear", date: obj["date"] };
  }
  if (typeof obj["name"] !== "string") return null;

  const entry: MealSetAction = { action: "set", date: obj["date"], name: obj["name"] };

  if (Array.isArray(obj["ingredients"])) entry.ingredients = parseIngredients(obj["ingredients"]);

  if (Array.isArray(obj["steps"])) {
    entry.steps = obj["steps"].filter((s): s is string => typeof s === "string");
  }

  return entry;
}

function toEntryData(row: { date: string; name: string; ingredients: string | null; steps: string | null }): MealEntryData {
  const data: MealEntryData = { date: row.date, name: row.name };
  if (row.ingredients) data.ingredients = JSON.parse(row.ingredients) as MealIngredient[];
  if (row.steps) data.steps = JSON.parse(row.steps) as string[];
  return data;
}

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
      "Set, update, or clear meal entries. Each object in meals must have a date; include name to set/update that day, omit name to clear it. All changes are applied atomically in a single transaction — pass both the new and old dates to move or swap meals without a separate delete call.",
    inputSchema: {
      type: "object",
      properties: {
        meals: {
          type: "array",
          description: "List of meal actions. Include name to upsert; omit name to clear that date.",
          items: {
            type: "object",
            properties: {
              date: { type: "string", description: "ISO date (e.g. '2026-05-07')." },
              name: { type: "string", description: "Meal name. Omit to clear this date." },
              ingredients: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    quantity: { type: "number" },
                    unit: { type: "string" },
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
    description: "Delete meal entries for one or more specific dates.",
    inputSchema: {
      type: "object",
      properties: {
        dates: {
          type: "array",
          items: { type: "string" },
          description: "ISO dates to delete (e.g. ['2026-05-07', '2026-05-08']).",
        },
      },
      required: ["dates"],
    },
  },
];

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
        return { content: [{ type: "text", text: "meals must be a non-empty array" }], isError: true };
      }
      const actions = (args["meals"] as unknown[]).map(parseMealAction);
      const invalid = actions.findIndex((a) => a === null);
      if (invalid !== -1) {
        return {
          content: [{ type: "text", text: `meals[${invalid}] is missing required field: date` }],
          isError: true,
        };
      }
      const validActions = actions as MealAction[];
      const toSet = validActions.filter((a): a is MealSetAction => a.action === "set");
      const toClear = validActions.filter((a): a is MealClearAction => a.action === "clear").map(a => a.date);

      const saved = await batchSetMealEntries(env.DB, householdId, toSet, toClear);

      // Update Vectorize (best-effort — never fail the write response)
      const vb = getVectorizeBindings(env);
      if (vb) {
        const vectorOps: Promise<unknown>[] = saved.map((meal) =>
          upsertMealVector(vb.index, householdId, meal.date, vb.ai, meal.name, meal.ingredients, []),
        );
        for (const date of toClear) {
          vectorOps.push(deleteMealVector(vb.index, householdId, date));
        }
        const vectorResults = await Promise.allSettled(vectorOps);
        for (const r of vectorResults) {
          if (r.status === "rejected") console.error("Failed to update meal vector:", r.reason);
        }
      }

      return {
        content: [{ type: "text", text: JSON.stringify(saved.map(toEntryData), null, 2) }],
      };
    }

    case "meal_plan_delete": {
      if (!Array.isArray(args["dates"]) || args["dates"].length === 0) {
        return { content: [{ type: "text", text: "dates must be a non-empty array" }], isError: true };
      }
      const dates = (args["dates"] as unknown[]).filter((d): d is string => typeof d === "string");
      const count = await deleteMealEntries(env.DB, householdId, dates);

      // Remove vectors from Vectorize (best-effort)
      const vb = getVectorizeBindings(env);
      if (vb) {
        const deleteResults = await Promise.allSettled(
          dates.map((date) => deleteMealVector(vb.index, householdId, date)),
        );
        for (const r of deleteResults) {
          if (r.status === "rejected") console.error("Failed to delete meal vector:", r.reason);
        }
      }

      return { content: [{ type: "text", text: JSON.stringify({ deleted: count }) }] };
    }

    default:
      return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }
}
