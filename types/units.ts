// Exact conversions within a family only — no mass<->volume or imperial approximations,
// since those would silently produce wrong nutrition numbers. Spoons and cups are the
// NZ metric ones.
const MASS_TO_GRAMS: Record<string, number> = {
  g: 1, gram: 1, grams: 1,
  kg: 1000, kilogram: 1000, kilograms: 1000,
  mg: 0.001, milligram: 0.001, milligrams: 0.001,
};
const VOLUME_TO_ML: Record<string, number> = {
  ml: 1, millilitre: 1, millilitres: 1, milliliter: 1, milliliters: 1,
  l: 1000, litre: 1000, litres: 1000, liter: 1000, liters: 1000,
  tsp: 5, teaspoon: 5, teaspoons: 5,
  tbsp: 15, tablespoon: 15, tablespoons: 15,
  cup: 250, cups: 250,
};
// One piece of the ingredient.
const COUNT_UNITS = new Set([
  "count", "ea", "each", "x", "piece", "pieces", "pc", "pcs", "clove", "cloves", "slice", "slices",
  "sprig", "sprigs", "leaf", "leaves", "head", "heads", "stalk", "stalks", "sheet", "sheets",
]);
// One container as bought, which is not one piece: a can of chickpeas, a pack of tortillas.
const PACK_UNITS = new Set(["can", "cans", "tin", "tins", "pack", "packs", "packet", "packets", "pk", "bunch", "bunches",
  "jar", "jars", "bag", "bags", "punnet", "punnets", "block", "blocks", "bottle", "bottles",
  "box", "boxes", "tub", "tubs", "loaf", "loaves",
]);

export const UNIT_HINT =
  "use g, kg, ml, l, tsp, tbsp, cup, count, clove, slice, sprig, can, jar, pack, bag or bunch, or leave out the unit and quantity";

export interface BaseAmount {
  kind: "g" | "ml" | "count" | "pack";
  value: number;
  factor: number; // base units in one of the given unit
}

/** An amount in its family's base unit, or null for a unit that isn't recognised. */
export function toBaseAmount(quantity: number, unit: string | null | undefined): BaseAmount | null {
  const u = (unit ?? "").trim().toLowerCase();
  if (u in MASS_TO_GRAMS) return { kind: "g", value: quantity * MASS_TO_GRAMS[u]!, factor: MASS_TO_GRAMS[u]! };
  if (u in VOLUME_TO_ML) return { kind: "ml", value: quantity * VOLUME_TO_ML[u]!, factor: VOLUME_TO_ML[u]! };
  if (u === "" || COUNT_UNITS.has(u)) return { kind: "count", value: quantity, factor: 1 };
  return PACK_UNITS.has(u) ? { kind: "pack", value: quantity, factor: 1 } : null;
}

export const isKnownUnit = (unit: string) => toBaseAmount(1, unit) !== null;

function metric(quantity: number, from: string, to: string): number | null {
  for (const family of [MASS_TO_GRAMS, VOLUME_TO_ML]) {
    if (from in family && to in family) return (quantity * family[from]!) / family[to]!;
  }
  return null;
}

/** The unit a stored profile is measured in, plus the size of one piece if known. */
export interface MeasuredProfile {
  serving_unit: string;
  unit_size: number | null;
  unit_size_unit: string | null;
}

const isMeasured = (unit: string) => unit in MASS_TO_GRAMS || unit in VOLUME_TO_ML;

/**
 * The unit a bare number means for this profile: its own unit, except for by-weight
 * profiles with a known piece size, where it is a count ("2 eggs").
 */
export function assumedUnit(profile: MeasuredProfile): string {
  const unit = profile.serving_unit.trim().toLowerCase();
  return isMeasured(unit) && profile.unit_size ? "count" : unit;
}

/** The units worth suggesting for a profile, all of which convert. */
export function unitOptions(profile: MeasuredProfile): string[] {
  const unit = profile.serving_unit.trim().toLowerCase();
  const family = (u: string) => (u in MASS_TO_GRAMS ? ["g", "kg"] : u in VOLUME_TO_ML ? ["ml", "l"] : []);
  const size = profile.unit_size ? profile.unit_size_unit : null;
  if (isMeasured(unit)) return [...family(unit), ...(size && family(unit).includes(size) ? ["count"] : [])];
  return [unit, ...(size && COUNT_UNITS.has(unit) ? family(size) : [])];
}

// Converts `quantity` into the profile's serving unit. Returns null when it can't be
// converted safely.
export function convertQuantity(quantity: number, unit: string | undefined, profile: MeasuredProfile): number | null {
  const to = profile.serving_unit.trim().toLowerCase();
  const from = unit?.trim().toLowerCase() || assumedUnit(profile);
  if (from === to || (COUNT_UNITS.has(from) && COUNT_UNITS.has(to))) return quantity;
  const direct = metric(quantity, from, to);
  if (direct !== null) return direct;

  const { unit_size: size, unit_size_unit: sizeUnit } = profile;
  if (!size || !sizeUnit) return null;
  if (COUNT_UNITS.has(from)) return metric(quantity * size, sizeUnit, to);
  if (COUNT_UNITS.has(to)) {
    const inSizeUnit = metric(quantity, from, sizeUnit);
    return inSizeUnit === null ? null : inSizeUnit / size;
  }
  return null;
}
