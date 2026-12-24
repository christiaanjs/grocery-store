import type { NwNutrient, NwProductDetail } from "./client.ts";

export interface NutritionPanel {
  serving_size: number;
  serving_unit: "g" | "ml";
  // "prepared" values describe the made-up food (e.g. diluted stock), not what's in the pack.
  preparation: "as_sold" | "prepared";
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  saturated_fat_g: number | null;
  sodium_mg: number | null;
  sugar_g: number | null;
}

const KJ_PER_KCAL = 4.184;

const UNITS: Record<string, "g" | "ml"> = { GRM: "g", MLT: "ml" };

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function toPanel(nutrients: NwNutrient[]): NutritionPanel | null {
  // Prefer as-sold figures; only fall back to "prepared" when that's all there is.
  const asSold = nutrients.filter((n) => n.preparationState !== "PREPARED");
  const rows = asSold.length > 0 ? asSold : nutrients;
  const first = rows[0];
  if (!first) return null;
  const servingUnit = UNITS[first.nutrientBasisQtyUom];
  if (!servingUnit || !(first.nutrientBasisQty > 0)) return null;

  const value = (...types: string[]): number | null => {
    for (const type of types) {
      const row = rows.find((n) => n.nutrientType === type && n.nutrientBasisQtyUom === first.nutrientBasisQtyUom);
      if (row?.qtyContained === undefined) continue;
      if (type === "ENER-" && row.nutrientUom === "KJO") return round(row.qtyContained / KJ_PER_KCAL);
      if (row.nutrientUom === "MGM" && type !== "NA") return round(row.qtyContained / 1000);
      return row.qtyContained;
    }
    return null;
  };

  return {
    serving_size: first.nutrientBasisQty,
    serving_unit: servingUnit,
    preparation: asSold.length > 0 ? "as_sold" : "prepared",
    calories: value("ENER-"),
    protein_g: value("PRO-"),
    carbs_g: value("CHO-"),
    fat_g: value("FAT"),
    fiber_g: value("FIBTG", "FIB-"),
    saturated_fat_g: value("FASAT"),
    sodium_mg: value("NA"),
    sugar_g: value("SUGAR"),
  };
}

/** The pack's nutrition panel per 100g/ml and per serving. Either may be absent. */
export function parseNutrition(product: NwProductDetail): {
  per_100: NutritionPanel | null;
  per_serving: NutritionPanel | null;
} {
  const nutrients = product.nutritionalInfo?.nutrients ?? [];
  return {
    per_100: toPanel(nutrients.filter((n) => n.nutrientBasisQuantityType === "BY_MEASURE")),
    per_serving: toPanel(nutrients.filter((n) => n.nutrientBasisQuantityType === "BY_SERVING")),
  };
}
