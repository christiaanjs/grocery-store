import type { NutrientRange, TargetStatus } from "./shared.ts";

// "unknown" when the missing values could change the answer.
export function judge(value: number, { min, max }: NutrientRange, complete: boolean): TargetStatus {
  if (max !== undefined && value > max) return "above";
  if (complete) return min !== undefined && value < min ? "below" : "within";
  return max === undefined && min !== undefined && value >= min ? "within" : "unknown";
}

// The base calorie range with the eaten-back share of a day's activity added.
export function activityAdjusted({ min, max }: NutrientRange, activityCalories: number, share: number): NutrientRange {
  const extra = Math.round(activityCalories * share);
  return {
    ...(min === undefined ? {} : { min: min + extra }),
    ...(max === undefined ? {} : { max: max + extra }),
  };
}
