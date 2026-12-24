export const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5" as const;
export const EMBEDDING_DIMENSIONS = 768;

/** Dinners keep the id they had when a day held one meal. */
export function mealVectorId(householdId: string, date: string, slot: string): string {
  return slot === "dinner" ? `${householdId}:${date}` : `${householdId}:${date}:${slot}`;
}

export function buildMealText(name: string, ingredients: string | null, tags: string[] = []): string {
  let text = name;
  if (ingredients) {
    try {
      const ings = JSON.parse(ingredients) as Array<{ name: string }>;
      const ingNames = ings.map((i) => i.name).join(", ");
      if (ingNames) text += `. Ingredients: ${ingNames}`;
    } catch { /* ignore malformed JSON */ }
  }
  if (tags.length > 0) text += `. Tags: ${tags.join(", ")}`;
  return text;
}
