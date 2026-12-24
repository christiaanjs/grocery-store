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
  // A blank quantity means the usual serving, as on the server.
  if (quantity.trim() === "" && profile.portion_size) {
    quantity = String(profile.portion_size);
    unit = profile.portion_unit ?? profile.serving_unit;
  }
  let ratio = 1;
  let amount = `${profile.serving_size} ${profile.serving_unit}`;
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

export interface Amount {
  quantity: string;
  unit: string;
}

/**
 * Fills the form with the profile's usual serving, without overwriting anything typed:
 * only blank fields, or ones still holding the previous prefill, change.
 */
export function prefill(
  current: Amount,
  previous: Amount,
  profile: IngredientMacrosData | undefined,
): { form: Amount; applied: Amount } {
  const applied = profile?.portion_size
    ? { quantity: String(profile.portion_size), unit: profile.portion_unit ?? profile.serving_unit }
    : { quantity: "", unit: "" };
  const untouched = current.quantity === previous.quantity && current.unit === previous.unit;
  const blank = current.quantity === "" && current.unit === "";
  return untouched || blank ? { form: applied, applied } : { form: current, applied: { quantity: "", unit: "" } };
}
