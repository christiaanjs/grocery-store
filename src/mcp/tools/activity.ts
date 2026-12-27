// Activity calories and how much of them is eaten back on top of the base calorie target.
import type { Env, ToolDefinition, ToolResult } from "../../types.ts";
import type { ActivityDay, ActivitySettings } from "../../../types/shared.ts";
import {
  addActivity,
  deleteActivities,
  getActivitySettings,
  listActivities,
  saveActivitySettings,
} from "../../db/activity.ts";
import { expiredBefore } from "../../strava/retention.ts";
import { loadTargets } from "./targets.ts";
import { isIsoDate } from "../../../types/dates.ts";
import { activityAdjusted } from "../../../types/targets.ts";

const MAX_DAYS = 92;

export const ACTIVITY_TOOLS: ToolDefinition[] = [
  {
    name: "activity_get",
    description:
      "The user's activity calories by day (entered by hand or imported from Strava), the share of them eaten back, and the day's calorie range: base target (excluding activity) plus that share. Give date, or date_from and date_to.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "ISO date." },
        date_from: { type: "string" },
        date_to: { type: "string" },
      },
    },
  },
  {
    name: "activity_log",
    description: "Log calories burned by an activity on a day.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "ISO date." },
        name: { type: "string", description: "e.g. run, gym. Defaults to activity." },
        calories: { type: "number" },
      },
      required: ["date", "calories"],
    },
  },
  {
    name: "activity_delete",
    description: "Delete activity entries by id (from activity_get).",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
    },
  },
  {
    name: "activity_settings_set",
    description:
      "Set what share of activity calories the user eats back, and whether the web app compares against base plus activity. Set the base target itself with plan_targets_set (base_calories).",
    inputSchema: {
      type: "object",
      properties: {
        calorie_share: { type: "number", description: "0 to 1, e.g. 0.5 for half." },
        use_base_target: { type: "boolean" },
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

async function days(env: Env, householdId: string, userId: string, from: string, to: string): Promise<ActivityDay[]> {
  const [entries, settings, targets] = await Promise.all([
    listActivities(env.DB, userId, from, to, expiredBefore(env.STRAVA_DATA_RETENTION_DAYS)),
    getActivitySettings(env.DB, userId),
    loadTargets(env.DB, householdId),
  ]);
  const result: ActivityDay[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const onDay = entries.filter((e) => e.date === date);
    const total = onDay.reduce((sum, e) => sum + e.calories, 0);
    const base = targets.base_calories;
    result.push({
      date,
      entries: onDay,
      activity_calories: total,
      eaten_back: Math.round(total * settings.calorie_share),
      ...settings,
      ...(base ? { base_calories: base, calorie_target: activityAdjusted(base, total, settings.calorie_share) } : {}),
    });
  }
  return result;
}

export async function handleActivityTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  householdId: string,
  userId: string,
): Promise<ToolResult> {
  if (name === "activity_get") {
    const from = args["date"] ?? args["date_from"];
    const to = args["date"] ?? args["date_to"] ?? from;
    if (!isIsoDate(from) || !isIsoDate(to)) return fail("Give date, or date_from and date_to, as YYYY-MM-DD");
    const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (span < 0 || span >= MAX_DAYS) return fail(`Ask for 1 to ${MAX_DAYS} days`);
    const result = await days(env, householdId, userId, from, to);
    return json(args["date"] === undefined ? result : result[0]);
  }

  if (name === "activity_log") {
    const { date, calories } = args;
    if (!isIsoDate(date)) return fail("date must be YYYY-MM-DD");
    if (typeof calories !== "number" || !Number.isFinite(calories) || calories <= 0) {
      return fail("calories must be a positive number");
    }
    const label = typeof args["name"] === "string" ? args["name"].trim() : "";
    await addActivity(env.DB, userId, { date, name: label || "activity", calories });
    const [day] = await days(env, householdId, userId, date, date);
    return json(day);
  }

  if (name === "activity_delete") {
    const ids = args["ids"];
    if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === "string")) return fail("ids must be a list");
    return json({ deleted: await deleteActivities(env.DB, userId, ids) });
  }

  const share = args["calorie_share"];
  const use = args["use_base_target"];
  if (share !== undefined && (typeof share !== "number" || !(share >= 0 && share <= 1))) {
    return fail("calorie_share must be between 0 and 1");
  }
  if (use !== undefined && typeof use !== "boolean") return fail("use_base_target must be true or false");
  const current = await getActivitySettings(env.DB, userId);
  const settings: ActivitySettings = {
    calorie_share: share ?? current.calorie_share,
    use_base_target: use ?? current.use_base_target,
  };
  await saveActivitySettings(env.DB, userId, settings);
  return json(settings);
}
