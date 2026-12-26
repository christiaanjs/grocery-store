import { describe, it, expect } from "vitest";
import { forecastDay, type LoggedDay } from "./forecast.ts";
import type { FoodLogEntryData, MealSlot, NutritionTotals, PlanEvaluation } from "../../types/shared.ts";

const totals = (calories: number): NutritionTotals => ({
  calories, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, saturated_fat_g: 0, sodium_mg: 0,
});

const meal = (slot: MealSlot, name: string, calories: number, incomplete: (keyof NutritionTotals)[] = []) => ({
  date: "2026-12-26", slot, name, servings: 2, per_person: totals(calories), incomplete, not_counted: [],
}) satisfies PlanEvaluation["meals"][number];

const day = (...logged: [category: string, name: string, calories: number][]): LoggedDay => ({
  entries: logged.map(([meal_category, name, calories], i) => ({
    ...totals(calories), id: String(i), date: "2026-12-26", meal_category, name, quantity: null, unit: null,
  }) satisfies FoodLogEntryData),
  totals: totals(logged.reduce((sum, [, , calories]) => sum + calories, 0)),
  incomplete: {},
});

const meals = [meal("breakfast", "Porridge", 300), meal("dinner", "Curry", 700)];

describe("forecastDay", () => {
  it("is the plan when nothing is logged", () => {
    expect(forecastDay(day(), meals, {}).totals.calories).toBe(1000);
  });

  it("swaps a planned meal for what was logged in its slot, and adds the rest", () => {
    const forecast = forecastDay(day(["Breakfast", "Toast", 250], ["snack", "Apple", 80]), meals, {});
    expect(forecast.totals.calories).toBe(1030);
    expect([...forecast.logged]).toEqual(["breakfast"]);
  });

  it("matches by name only outside the slots", () => {
    expect(forecastDay(day(["other", "curry", 650]), meals, {}).totals.calories).toBe(950);
    // Leftovers at lunch don't stand in for tonight's dinner.
    expect(forecastDay(day(["lunch", "Curry", 650]), meals, {}).totals.calories).toBe(1650);
  });

  it("ignores gaps in a planned meal once it is logged", () => {
    const gappy = [meal("dinner", "Curry", 700, ["calories"])];
    const targets = { calories: { min: 500, max: 900 } };
    const before = forecastDay(day(), gappy, targets);
    expect([before.incomplete, before.against_targets.calories]).toEqual([["calories"], "unknown"]);
    const after = forecastDay(day(["dinner", "Curry", 600]), gappy, targets);
    expect([after.incomplete, after.against_targets.calories]).toEqual([[], "within"]);
  });
});
