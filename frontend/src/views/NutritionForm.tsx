import { useState } from "preact/hooks";
import { setIngredientMacros, type IngredientMacrosData } from "../api.ts";

const NUMBERS = [
  ["calories", "Calories"],
  ["protein_g", "Protein (g)"],
  ["carbs_g", "Carbs (g)"],
  ["fat_g", "Fat (g)"],
  ["saturated_fat_g", "Sat fat (g)"],
  ["fiber_g", "Fiber (g)"],
  ["sodium_mg", "Sodium (mg)"],
] as const;

interface Props {
  name: string;
  current: IngredientMacrosData | null;
  onSaved: () => void;
  onCancel: () => void;
  onAuthError: (err: unknown) => void;
}

// Enters or corrects an ingredient's nutrition by hand, e.g. for produce with no panel.
export function NutritionForm({ name, current, onSaved, onCancel, onAuthError }: Props) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const text = (v: number | string | null | undefined) => (v === null || v === undefined ? "" : String(v));
    return {
      serving_size: text(current?.serving_size ?? 100),
      serving_unit: current?.serving_unit ?? "g",
      portion_size: text(current?.portion_size),
      portion_unit: current?.portion_unit ?? "",
      unit_size: text(current?.unit_size),
      ...Object.fromEntries(NUMBERS.map(([field]) => [field, text(current?.[field])])),
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: Event) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    // The form is the whole profile, so an empty optional field clears the stored value.
    const number = (field: string) => (values[field] ? Number(values[field]) : null);
    try {
      await setIngredientMacros({
        name,
        serving_size: number("serving_size") ?? undefined,
        serving_unit: values.serving_unit?.trim() || undefined,
        calories: Number(values.calories),
        protein_g: number("protein_g"),
        carbs_g: number("carbs_g"),
        fat_g: number("fat_g"),
        saturated_fat_g: number("saturated_fat_g"),
        fiber_g: number("fiber_g"),
        sodium_mg: number("sodium_mg"),
        unit_size: number("unit_size"),
        portion_size: number("portion_size"),
        portion_unit: values.portion_unit?.trim() || values.serving_unit?.trim() || undefined,
      });
      onSaved();
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to save");
      setSaving(false);
    }
  }

  const field = (key: string, label: string, numeric = true, required = false) => (
    <label key={key}>
      {label}
      <input
        type={numeric ? "number" : "text"}
        {...(numeric ? { min: "0", step: "any" } : {})}
        required={required}
        value={values[key]}
        onInput={(e) => {
          const value = (e.target as HTMLInputElement).value;
          setValues((v) => ({ ...v, [key]: value }));
        }}
      />
    </label>
  );

  return (
    <form class="nutrition-inline-form" onSubmit={save}>
      {error && <p class="inline-error">{error}</p>}
      <div>
        {field("serving_size", "Values are per", true, true)}
        {field("serving_unit", "Unit", false, true)}
        {NUMBERS.map(([key, label]) => field(key, label, true, key === "calories"))}
        {field("portion_size", "Usual serving")}
        {field("portion_unit", "Serving unit", false)}
        {field("unit_size", "Weight of one (g)")}
      </div>
      <div class="nutrition-inline-actions">
        <button type="submit" class="grocery-product-btn" disabled={saving}>
          {saving ? "Saving…" : "Save nutrition"}
        </button>
        <button type="button" class="grocery-product-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
