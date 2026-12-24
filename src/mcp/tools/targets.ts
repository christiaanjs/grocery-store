// The household's saved nutrition targets, budget and default servings.
import type { PlanTargets } from "../../types.ts";
import { listPreferences } from "../../db/queries.ts";

export const TARGETS_KEY = "nutrition_targets";

export async function loadTargets(db: D1Database, householdId: string): Promise<PlanTargets> {
  const [preference] = await listPreferences(db, householdId, TARGETS_KEY);
  if (!preference) return { per_day: {} };
  try {
    const parsed = JSON.parse(preference.value) as Partial<PlanTargets>;
    return { ...parsed, per_day: parsed.per_day ?? {} };
  } catch {
    return { per_day: {} }; // the preference can also be edited as free text
  }
}
