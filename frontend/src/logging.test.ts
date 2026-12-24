import { describe, expect, it } from "vitest";
import { findProfile, loggableNames, namesFrom, previewEntry } from "./logging.ts";
import { unitOptions } from "../../types/units.ts";
import type { IngredientMacrosData } from "../../types/shared.ts";

const egg: IngredientMacrosData = {
  name: "egg", serving_size: 1, serving_unit: "count", calories: 65, protein_g: 6,
  carbs_g: null, fat_g: 4.5, fiber_g: null, saturated_fat_g: null, sodium_mg: null,
  unit_size: 46, unit_size_unit: "g",
};
const names = namesFrom([{ name: "egg", aliases: ["free range eggs"] }]);

describe("food log form", () => {
  it("finds a profile by any of the ingredient's names", () => {
    expect(findProfile("Free Range Eggs", [egg], names)).toBe(egg);
    expect(findProfile("bacon", [egg], names)).toBeUndefined();
    expect(loggableNames([egg], names)).toEqual(["egg", "free range eggs"]);
  });

  it("suggests only units that convert", () => {
    const measured = { serving_unit: "g", unit_size: null, unit_size_unit: null };
    expect(unitOptions(measured)).toEqual(["g", "kg"]);
    expect(unitOptions({ ...measured, unit_size: 46, unit_size_unit: "g" })).toEqual(["g", "kg", "count"]);
    expect(unitOptions({ serving_unit: "count", unit_size: 46, unit_size_unit: "g" })).toEqual(["count", "g", "kg"]);
  });

  it("previews the amount, or says why it can't", () => {
    expect(previewEntry(egg, "92", "g")).toEqual({
      ok: true,
      text: "92 g: 130 kcal · 12 g protein · carbs unknown · 9 g fat",
    });
    expect(previewEntry(egg, "", "").text).toContain("1 serving: 65 kcal");
    expect(previewEntry(egg, "1", "cup").ok).toBe(false);
  });
});
