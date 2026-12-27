// What the day is heading for: what's been logged, plus the planned meals still to come.
import { MEAL_SLOTS } from "../../types/shared.ts";
import type {
  FoodLogEntryData,
  MealSlot,
  NutritionTotals,
  PlanEvaluation,
  PlanTargets,
  TargetStatus,
} from "../../types/shared.ts";
import { judge } from "../../types/targets.ts";

export interface LoggedDay {
  entries: FoodLogEntryData[];
  totals: NutritionTotals;
  incomplete: Partial<Record<keyof NutritionTotals, string[]>>;
}

const key = (text: string) => text.trim().toLowerCase();

// A meal is logged when something was logged under its slot. An entry filed outside
// the slots ("other", say) still counts if it has the meal's name.
function loggedSlots(entries: FoodLogEntryData[], meals: PlanEvaluation["meals"]): Set<MealSlot> {
  const slots: readonly string[] = MEAL_SLOTS;
  const categories = new Set(entries.map(e => key(e.meal_category)));
  const loose = new Set(entries.filter(e => !slots.includes(key(e.meal_category))).map(e => key(e.name)));
  return new Set(meals.filter(m => categories.has(m.slot) || loose.has(key(m.name))).map(m => m.slot));
}

export function forecastDay(day: LoggedDay, meals: PlanEvaluation["meals"], targets: PlanTargets["per_day"]) {
  const logged = loggedSlots(day.entries, meals);
  const toCome = meals.filter(m => !logged.has(m.slot));
  const totals = { ...day.totals };
  const incomplete: (keyof NutritionTotals)[] = [];
  const against_targets: Partial<Record<keyof NutritionTotals, TargetStatus>> = {};
  for (const field of Object.keys(totals) as (keyof NutritionTotals)[]) {
    for (const meal of toCome) totals[field] += meal.per_person[field];
    const complete = !day.incomplete[field] && !toCome.some(m => m.incomplete.includes(field));
    if (!complete) incomplete.push(field);
    const range = targets[field];
    if (range) against_targets[field] = judge(totals[field], range, complete);
  }
  return { totals, incomplete, against_targets, logged };
}
