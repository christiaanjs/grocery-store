// Ties the food log form to stored nutrition profiles, mirroring what the server will do.
import { IngredientNames, nameKey } from "../../types/ingredients.ts";
import { assumedUnit, convertQuantity } from "../../types/units.ts";
import type { IngredientMacrosData } from "../../types/shared.ts";

export interface KnownIngredient {
  name: string;
  aliases: string[];
}

export function namesFrom(ingredients: KnownIngredient[]): IngredientNames {
  return new IngredientNames(ingredients.flatMap((i) => i.aliases.map((alias) => ({ alias, name: i.name }))));
}

/** Every name that would find a stored profile, for suggestions. */
export function loggableNames(profiles: IngredientMacrosData[], names: IngredientNames): string[] {
  const all = profiles.flatMap((p) => [p.name, names.display(p.name), ...names.aliases(p.name)]);
  return [...new Map(all.map((n) => [nameKey(n), n])).values()].sort((a, b) => a.localeCompare(b));
}

export function findProfile(
  typed: string,
  profiles: IngredientMacrosData[],
  names: IngredientNames,
): IngredientMacrosData | undefined {
  return typed.trim() ? names.pick(typed, profiles, (p) => p.name) : undefined;
}

const toMeasured = (p: IngredientMacrosData) => ({
  serving_unit: p.serving_unit,
  unit_size: p.unit_size ?? null,
  unit_size_unit: p.unit_size_unit ?? null,
});

const round = (n: number) => Math.round(n * 10) / 10;

/** What logging this amount would record, or why it can't be. */
export function previewEntry(
  profile: IngredientMacrosData,
  quantity: string,
  unit: string,
): { ok: boolean; text: string } {
  let ratio = 1;
  let amount = "1 serving";
  if (quantity.trim() !== "") {
    const measured = toMeasured(profile);
    const used = unit.trim() || assumedUnit(measured);
    const converted = convertQuantity(Number(quantity), unit, measured);
    if (converted === null) {
      return { ok: false, text: `Can't convert "${used}" — this is stored per ${profile.serving_unit}.` };
    }
    ratio = converted / profile.serving_size;
    amount = `${quantity} ${used}`;
  }
  const macros = [
    ["protein", profile.protein_g],
    ["carbs", profile.carbs_g],
    ["fat", profile.fat_g],
  ] as const;
  const parts = [
    `${round(profile.calories * ratio)} kcal`,
    ...macros.map(([label, value]) => (value === null ? `${label} unknown` : `${round(value * ratio)} g ${label}`)),
  ];
  return { ok: true, text: `${amount}: ${parts.join(" · ")}` };
}
