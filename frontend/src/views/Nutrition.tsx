import { useState, useEffect, useCallback, useRef } from "preact/hooks";
import {
  getFoodLogDay,
  addFoodLogEntries,
  deleteFoodLogEntries,
  listIngredientMacros,
  setIngredientMacros,
  deleteIngredientMacros,
  logMealToFoodLog,
  MEAL_SLOTS,
  type MealSlot,
  getMealPlan,
  evaluatePlan,
  type PlanEvaluation,
  type TargetStatus,
  listIngredients,
  getActivityDay,
  getPlanTargets,
  getStravaStatus,
  type StravaStatus,
  type ActivityDay,
  type PlanTargets,
  type FoodLogEntryData,
  type IngredientMacrosData,
  type NutritionTotals,
} from "../api.ts";
import { localDateStr } from "../hooks/useUrlState.ts";
import { useRefreshOnReturn } from "../hooks/useRefreshOnReturn.ts";
import { findProfile, loggableNames, namesFrom, prefill, previewEntry, type KnownIngredient } from "../logging.ts";
import { forecastDay } from "../forecast.ts";
import { ActivityPanel } from "./ActivityPanel.tsx";
import { unitOptions } from "../../../types/units.ts";

const MEAL_CATEGORIES = ["breakfast", "lunch", "dinner", "snack"];

const NUTRIENTS: { key: keyof NutritionTotals; label: string; unit: string; short: string }[] = [
  { key: "calories", label: "Calories", unit: "", short: " cal" },
  { key: "protein_g", label: "Protein", unit: "g", short: "g P" },
  { key: "carbs_g", label: "Carbs", unit: "g", short: "g C" },
  { key: "fat_g", label: "Fat", unit: "g", short: "g F" },
  { key: "fiber_g", label: "Fiber", unit: "g", short: "g fiber" },
  { key: "saturated_fat_g", label: "Sat fat", unit: "g", short: "g sat fat" },
  { key: "sodium_mg", label: "Sodium", unit: "mg", short: "mg Na" },
];

const STATUS_MARK: Record<TargetStatus, string> = { below: "▼", within: "✓", above: "▲", unknown: "?" };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + days);
  return localDateStr(d);
}

function zeroTotals(): NutritionTotals {
  return { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, saturated_fat_g: 0, sodium_mg: 0 };
}

interface EntryFormState {
  name: string;
  meal_category: string;
  quantity: string;
  unit: string;
  calories: string;
  protein_g: string;
  carbs_g: string;
  fat_g: string;
  fiber_g: string;
  saturated_fat_g: string;
  sodium_mg: string;
}

const EMPTY_ENTRY_FORM: EntryFormState = {
  name: "",
  meal_category: "",
  quantity: "",
  unit: "",
  calories: "",
  protein_g: "",
  carbs_g: "",
  fat_g: "",
  fiber_g: "",
  saturated_fat_g: "",
  sodium_mg: "",
};

interface MacroFormState {
  name: string;
  serving_size: string;
  serving_unit: string;
  calories: string;
  protein_g: string;
  carbs_g: string;
  fat_g: string;
  fiber_g: string;
  saturated_fat_g: string;
  sodium_mg: string;
  unit_size: string;
  portion_size: string;
  portion_unit: string;
}

const EMPTY_MACRO_FORM: MacroFormState = {
  name: "",
  serving_size: "100",
  serving_unit: "g",
  calories: "",
  protein_g: "",
  carbs_g: "",
  fat_g: "",
  fiber_g: "",
  saturated_fat_g: "",
  sodium_mg: "",
  unit_size: "",
  portion_size: "",
  portion_unit: "",
};

interface Props {
  onAuthError: (err: unknown) => void;
}

export function Nutrition({ onAuthError }: Props) {
  const [mode, setMode] = useState<"log" | "macros">("log");

  // ── Daily log state ──────────────────────────────────────────────────────
  const [date, setDate] = useState(() => localDateStr(new Date()));
  const [entries, setEntries] = useState<FoodLogEntryData[]>([]);
  const [entriesDate, setEntriesDate] = useState<string | null>(null);
  const [totals, setTotals] = useState<NutritionTotals>(zeroTotals());
  const [incomplete, setIncomplete] = useState<Partial<Record<keyof NutritionTotals, string[]>>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState<EntryFormState>(EMPTY_ENTRY_FORM);
  const [manualCalories, setManualCalories] = useState(false);
  const [adding, setAdding] = useState(false);

  // ── Activity and the calorie target ──────────────────────────────────────
  const [activity, setActivity] = useState<ActivityDay | null>(null);
  const [savedTargets, setSavedTargets] = useState<PlanTargets | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [strava, setStrava] = useState<StravaStatus | null>(null);

  // ── Meal plan for the day ────────────────────────────────────────────────
  const [plan, setPlan] = useState<PlanEvaluation | null>(null); // null = nothing planned
  const [planLoading, setPlanLoading] = useState(true);
  const [planError, setPlanError] = useState<string | null>(null);

  // ── Re-log a planned meal ────────────────────────────────────────────────
  const [mealSourceDate, setMealSourceDate] = useState(() => localDateStr(new Date()));
  const [mealLogCategory, setMealLogCategory] = useState("");
  const [mealSourceSlot, setMealSourceSlot] = useState<MealSlot | "">("");
  const [loggingMeal, setLoggingMeal] = useState(false);
  const [mealLogResult, setMealLogResult] = useState<string | null>(null);

  // ── Macros library state ─────────────────────────────────────────────────
  const [macrosLibrary, setMacrosLibrary] = useState<IngredientMacrosData[]>([]);
  const [ingredients, setIngredients] = useState<KnownIngredient[]>([]);
  const [macrosLoading, setMacrosLoading] = useState(true);
  const [macrosError, setMacrosError] = useState<string | null>(null);
  const [macroForm, setMacroForm] = useState<MacroFormState>(EMPTY_MACRO_FORM);
  const [editingMacro, setEditingMacro] = useState<string | null>(null);

  const dayRequest = useRef(0);
  const loadDay = useCallback(async (quiet = false) => {
    const request = ++dayRequest.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const day = await getFoodLogDay(date);
      if (request !== dayRequest.current) return;
      setEntries(day.entries);
      setEntriesDate(date);
      setTotals(day.totals);
      setIncomplete(day.incomplete ?? {});
    } catch (err) {
      if (request !== dayRequest.current) return;
      onAuthError(err);
      if (!quiet) setError(err instanceof Error ? err.message : "Failed to load food log");
    } finally {
      if (request === dayRequest.current) setLoading(false);
    }
  }, [date, onAuthError]);

  // Only the newest request wins: the date can change while one is in flight.
  const activityRequest = useRef(0);
  const loadActivity = useCallback(async () => {
    const request = ++activityRequest.current;
    setActivityError(null);
    try {
      const [day, targets] = await Promise.all([getActivityDay(date), getPlanTargets()]);
      if (request !== activityRequest.current) return;
      setActivity(day);
      setSavedTargets(targets);
    } catch (err) {
      onAuthError(err);
      setActivityError(err instanceof Error ? err.message : "Failed to load activity");
    }
  }, [date, onAuthError]);

  // A save can finish after the date has changed; reload whichever day is showing by then.
  const latestLoadActivity = useRef(loadActivity);
  latestLoadActivity.current = loadActivity;

  const loadMacros = useCallback(async () => {
    setMacrosLoading(true);
    setMacrosError(null);
    try {
      setMacrosLibrary(await listIngredientMacros());
    } catch (err) {
      onAuthError(err);
      setMacrosError(err instanceof Error ? err.message : "Failed to load macros library");
    } finally {
      setMacrosLoading(false);
    }
  }, [onAuthError]);

  useEffect(() => { void loadDay(); }, [loadDay]);
  useEffect(() => { void loadActivity(); }, [loadActivity]);
  // Without the status there's no import button; everything else still works.
  useEffect(() => { getStravaStatus().then(setStrava).catch(onAuthError); }, [onAuthError]);
  const planRequest = useRef(0);
  const loadPlan = useCallback(async (quiet = false) => {
    const request = ++planRequest.current; // the date can change before this finishes
    if (!quiet) {
      setPlan(null);
      setPlanError(null);
      setPlanLoading(true);
    }
    try {
      const meals = await getMealPlan(date, date);
      // Evaluating an empty day is an error, so only ask when something is planned.
      const next = meals.length > 0 ? await evaluatePlan(date, date, { costs: false }) : null;
      if (request !== planRequest.current) return;
      setPlan(next);
      setPlanError(null);
    } catch (err) {
      onAuthError(err);
      if (request === planRequest.current && !quiet) {
        setPlanError(err instanceof Error ? err.message : "Failed to load the meal plan");
      }
    } finally {
      if (request === planRequest.current) setPlanLoading(false);
    }
  }, [date, onAuthError]);
  // Reloads on returning from the macros library, which changes planned values.
  useEffect(() => {
    if (mode === "log") void loadPlan();
  }, [mode, loadPlan]);
  useRefreshOnReturn(() => {
    if (mode !== "log") return;
    void loadDay(true);
    void loadActivity();
    void loadPlan(true);
  });
  useEffect(() => { void loadMacros(); }, [loadMacros]);
  // Other names only widen the suggestions, so the form still works if this fails.
  useEffect(() => {
    listIngredients().then(r => setIngredients(r.ingredients)).catch(onAuthError);
  }, [onAuthError]);

  async function handleAddEntry(e: Event) {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) return;

    if (manualCalories && !form.calories) {
      setError("Calories is required when entering macros manually");
      return;
    }

    setAdding(true);
    setError(null);
    try {
      const entry: Record<string, unknown> = {
        name,
        meal_category: form.meal_category.trim() || "other",
      };
      if (form.quantity) entry["quantity"] = Number(form.quantity);
      if (form.unit.trim()) entry["unit"] = form.unit.trim();
      if (manualCalories) {
        entry["calories"] = Number(form.calories);
        if (form.protein_g) entry["protein_g"] = Number(form.protein_g);
        if (form.carbs_g) entry["carbs_g"] = Number(form.carbs_g);
        if (form.fat_g) entry["fat_g"] = Number(form.fat_g);
        if (form.fiber_g) entry["fiber_g"] = Number(form.fiber_g);
        if (form.saturated_fat_g) entry["saturated_fat_g"] = Number(form.saturated_fat_g);
        if (form.sodium_mg) entry["sodium_mg"] = Number(form.sodium_mg);
      }
      await addFoodLogEntries(date, [entry as never]);
      setForm(EMPTY_ENTRY_FORM);
      setManualCalories(false);
      await loadDay();
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to log entry");
    } finally {
      setAdding(false);
    }
  }

  async function handleLogMeal(e: Event) {
    e.preventDefault();
    setLoggingMeal(true);
    setMealLogResult(null);
    setError(null);
    try {
      const result = await logMealToFoodLog(mealSourceDate, {
        log_date: date,
        slot: mealSourceSlot || undefined,
        meal_category: mealLogCategory.trim() || undefined,
      });
      const logged = result.entries[0];
      let msg = logged ? `Logged "${logged.name}" — ${round1(logged.calories)} cal` : "Logged";
      if (result.missing_macros_for && result.missing_macros_for.length > 0) {
        msg += ` (no stored macros for: ${result.missing_macros_for.join(", ")})`;
      }
      setMealLogResult(msg);
      await loadDay();
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to log meal");
    } finally {
      setLoggingMeal(false);
    }
  }

  async function handleDeleteEntry(id: string) {
    try {
      await deleteFoodLogEntries({ ids: [id] });
      setEntries(prev => prev.filter(e => e.id !== id));
      await loadDay();
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to delete entry");
    }
  }

  async function handleSaveMacro(e: Event) {
    e.preventDefault();
    const name = macroForm.name.trim();
    if (!name || !macroForm.calories) return;
    try {
      // This form always represents the full desired state, so an empty field means
      // "clear this value" (null), not "leave whatever was there before" (undefined).
      await setIngredientMacros({
        name,
        serving_size: macroForm.serving_size ? Number(macroForm.serving_size) : undefined,
        serving_unit: macroForm.serving_unit.trim() || undefined,
        calories: Number(macroForm.calories),
        protein_g: macroForm.protein_g ? Number(macroForm.protein_g) : null,
        carbs_g: macroForm.carbs_g ? Number(macroForm.carbs_g) : null,
        fat_g: macroForm.fat_g ? Number(macroForm.fat_g) : null,
        fiber_g: macroForm.fiber_g ? Number(macroForm.fiber_g) : null,
        saturated_fat_g: macroForm.saturated_fat_g ? Number(macroForm.saturated_fat_g) : null,
        sodium_mg: macroForm.sodium_mg ? Number(macroForm.sodium_mg) : null,
        unit_size: macroForm.unit_size ? Number(macroForm.unit_size) : null,
        portion_size: macroForm.portion_size ? Number(macroForm.portion_size) : null,
        portion_unit: macroForm.portion_unit.trim() || macroForm.serving_unit.trim() || undefined,
      });
      setMacroForm(EMPTY_MACRO_FORM);
      setEditingMacro(null);
      await loadMacros();
    } catch (err) {
      onAuthError(err);
      setMacrosError(err instanceof Error ? err.message : "Failed to save macros");
    }
  }

  function startEditMacro(m: IngredientMacrosData) {
    setEditingMacro(m.name);
    setMacroForm({
      name: m.name,
      serving_size: String(m.serving_size),
      serving_unit: m.serving_unit,
      calories: String(m.calories),
      protein_g: m.protein_g != null ? String(m.protein_g) : "",
      carbs_g: m.carbs_g != null ? String(m.carbs_g) : "",
      fat_g: m.fat_g != null ? String(m.fat_g) : "",
      fiber_g: m.fiber_g != null ? String(m.fiber_g) : "",
      saturated_fat_g: m.saturated_fat_g != null ? String(m.saturated_fat_g) : "",
      sodium_mg: m.sodium_mg != null ? String(m.sodium_mg) : "",
      unit_size: m.unit_size != null ? String(m.unit_size) : "",
      portion_size: m.portion_size != null ? String(m.portion_size) : "",
      portion_unit: m.portion_unit ?? "",
    });
  }

  async function handleDeleteMacro(name: string) {
    try {
      await deleteIngredientMacros(name);
      setMacrosLibrary(prev => prev.filter(m => m.name !== name));
    } catch (err) {
      onAuthError(err);
      setMacrosError(err instanceof Error ? err.message : "Failed to delete macros");
    }
  }

  const names = namesFrom(ingredients);
  const profile = findProfile(form.name, macrosLibrary, names);
  const units = profile
    ? unitOptions({ serving_unit: profile.serving_unit, unit_size: profile.unit_size ?? null, unit_size_unit: profile.unit_size_unit ?? null })
    : ["g", "ml", "count"];
  const preview = profile && !manualCalories ? previewEntry(profile, form.quantity, form.unit) : null;

  // Choosing a food fills in its usual serving.
  const prefilled = useRef({ quantity: "", unit: "" });
  const portionKey = profile ? `${profile.name}|${profile.portion_size ?? ""}|${profile.portion_unit ?? ""}` : "";
  useEffect(() => {
    const next = prefill({ quantity: form.quantity, unit: form.unit }, prefilled.current, profile);
    prefilled.current = next.applied;
    setForm(s => ({ ...s, ...next.form }));
  }, [portionKey]);

  // A "≥" marks a total that some entry had no value for.
  const atLeast = (field: keyof NutritionTotals) => (incomplete[field] ? "≥" : "");
  const plannedMeals = plan ? [...plan.meals].sort((a, b) => MEAL_SLOTS.indexOf(a.slot) - MEAL_SLOTS.indexOf(b.slot)) : [];
  // With the base target switched on, it replaces the fixed calorie range.
  const dayActivity = activity?.date === date ? activity : null;
  const activityTarget = dayActivity?.use_base_target ? dayActivity.calorie_target : undefined;
  // Both halves load separately, so wait until they describe the same day.
  const forecast =
    plan && entriesDate === date && !loading
      ? forecastDay(
          { entries, totals, incomplete },
          plannedMeals,
          activityTarget ? { ...plan.targets.per_day, calories: activityTarget } : plan.targets.per_day,
        )
      : null;
  const incompleteNames = [
    ...new Set([...Object.values(incomplete).flat(), ...plannedMeals.flatMap(m => m.not_counted)]),
  ];
  const hasLowerBound = incompleteNames.length > 0 || plannedMeals.some(m => m.incomplete.length > 0);

  const stat = ({ key, label, unit }: (typeof NUTRIENTS)[number], small: boolean) => {
    const status = forecast?.against_targets[key];
    return (
      <div key={key} class={`nutrition-total-stat${small ? " nutrition-total-stat--small" : ""}`}>
        <span class="nutrition-total-value">{atLeast(key)}{round1(totals[key])}{unit}</span>
        <span class="nutrition-total-label">{label}</span>
        {forecast && (
          <span
            class={`nutrition-total-plan${status ? ` target--${status}` : ""}`}
            title={status ? `Forecast is ${status} target` : undefined}
          >
            Forecast {forecast.incomplete.includes(key) ? "≥" : ""}{round1(forecast.totals[key])}{unit}
            {status && <span class="target-mark" aria-label={`${status} target`}>{STATUS_MARK[status]}</span>}
          </span>
        )}
      </div>
    );
  };

  const grouped = entries.reduce<Record<string, FoodLogEntryData[]>>((acc, e) => {
    (acc[e.meal_category] ??= []).push(e);
    return acc;
  }, {});
  const usedCategories = Object.keys(grouped);
  const categoryOrder = [
    ...MEAL_CATEGORIES.filter(c => usedCategories.includes(c)),
    ...usedCategories.filter(c => !MEAL_CATEGORIES.includes(c)).sort(),
  ];

  return (
    <div class="nutrition-view">
      <div class="history-mode-bar">
        <button class={`filter-btn${mode === "log" ? " active" : ""}`} onClick={() => setMode("log")}>
          Daily log
        </button>
        <button class={`filter-btn${mode === "macros" ? " active" : ""}`} onClick={() => setMode("macros")}>
          Macros library
        </button>
      </div>

      {mode === "log" && (
        <div>
          <div class="nutrition-toolbar">
            <button class="btn-secondary" onClick={() => setDate(d => addDays(d, -1))}>← Prev day</button>
            <input
              type="date"
              class="grocery-date-input"
              value={date}
              onInput={e => setDate((e.target as HTMLInputElement).value)}
            />
            <button class="btn-secondary" onClick={() => setDate(d => addDays(d, 1))}>Next day →</button>
            <button class="btn-secondary" onClick={() => setDate(localDateStr(new Date()))}>Today</button>
          </div>

          <div class="nutrition-totals-bar">
            {NUTRIENTS.slice(0, 4).map(n => stat(n, false))}
          </div>
          <div class="nutrition-totals-bar nutrition-totals-bar--secondary">
            {NUTRIENTS.slice(4).map(n => stat(n, true))}
          </div>

          {activityError && <p class="inline-error">{activityError}</p>}
          {dayActivity && (
            <ActivityPanel
              day={dayActivity}
              fixedTarget={savedTargets?.per_day.calories}
              logged={entriesDate === date ? totals.calories : undefined}
              strava={strava}
              onChange={() => latestLoadActivity.current()}
              onAuthError={onAuthError}
            />
          )}

          {forecast && (
            <p class="nutrition-form-hint">
              Large figures are what you've logged. Forecast adds one serving of each planned meal you haven't logged
              {Object.keys(forecast.against_targets).length > 0 ? ", and is compared with your daily targets" : ""}.
            </p>
          )}

          {hasLowerBound && (
            <p class="nutrition-form-hint">
              ≥ means at least this much: some values are unknown
              {incompleteNames.length > 0 ? ` for ${incompleteNames.join(", ")}` : ""}.
            </p>
          )}

          <div class="nutrition-group nutrition-plan">
            <h3 class="nutrition-group-title">Meal plan</h3>
            {planLoading && <p class="loading">Loading…</p>}
            {planError && <p class="inline-error">{planError}</p>}
            {!planLoading && !planError && plannedMeals.length === 0 && (
              <p class="nutrition-empty">Nothing planned for {date}.</p>
            )}
            {plannedMeals.length > 0 && (
              <ul class="nutrition-entry-list">
                {plannedMeals.map(meal => (
                  <li key={meal.slot} class="nutrition-entry">
                    <div class="nutrition-entry-info">
                      <span class="nutrition-entry-name">{meal.name}</span>
                      <span class="nutrition-entry-meta">
                        {meal.slot}
                        {forecast?.logged.has(meal.slot) ? " · logged" : ""}
                      </span>
                      {meal.not_counted.length > 0 && (
                        <span class="nutrition-entry-gap">Not counted: {meal.not_counted.join(", ")}</span>
                      )}
                    </div>
                    <div class="nutrition-entry-macros">
                      {NUTRIENTS.map(n => (
                        <span key={n.key}>
                          {meal.incomplete.includes(n.key) ? "≥" : ""}{round1(meal.per_person[n.key])}{n.short}
                        </span>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error && <p class="inline-error">{error}</p>}

          <form class="nutrition-add-form" onSubmit={handleLogMeal}>
            <h3 class="nutrition-form-title">Re-log a planned meal</h3>
            <p class="nutrition-form-hint">
              Pulls the ingredient list from a saved meal plan entry and computes calories/macros from the macros library — no retyping a recipe's nutrition by hand.
            </p>
            <div class="nutrition-form-row">
              <label class="nutrition-inline-label">
                From date
                <input
                  type="date"
                  value={mealSourceDate}
                  onInput={e => setMealSourceDate((e.target as HTMLInputElement).value)}
                />
              </label>
              <select
                aria-label="Which planned meal"
                value={mealSourceSlot}
                onChange={e => setMealSourceSlot((e.target as HTMLSelectElement).value as MealSlot | "")}
              >
                <option value="">Dinner or only meal</option>
                {MEAL_SLOTS.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <input
                type="text"
                list="meal-category-options"
                placeholder="Log as (e.g. lunch)"
                value={mealLogCategory}
                onInput={e => setMealLogCategory((e.target as HTMLInputElement).value)}
              />
              <button type="submit" class="btn-secondary" disabled={loggingMeal}>
                {loggingMeal ? "Logging…" : `Log to ${date}`}
              </button>
            </div>
            {mealLogResult && <p class="nutrition-relog-result">{mealLogResult}</p>}
          </form>

          <form class="nutrition-add-form" onSubmit={handleAddEntry}>
            <datalist id="macro-name-options">
              {loggableNames(macrosLibrary, names).map(n => <option key={n} value={n} />)}
            </datalist>
            <datalist id="meal-category-options">
              {MEAL_CATEGORIES.map(c => <option key={c} value={c} />)}
            </datalist>
            <datalist id="unit-options">
              {units.map(u => <option key={u} value={u} />)}
            </datalist>
            <div class="nutrition-form-row">
              <label class="nutrition-inline-label">
                Food
                <input
                  type="text"
                  list="macro-name-options"
                  placeholder="Ingredient or meal name"
                  value={form.name}
                  onInput={e => setForm(s => ({ ...s, name: (e.target as HTMLInputElement).value }))}
                  required
                />
              </label>
              <label class="nutrition-inline-label">
                Meal
                <input
                  type="text"
                  list="meal-category-options"
                  placeholder="other"
                  value={form.meal_category}
                  onInput={e => setForm(s => ({ ...s, meal_category: (e.target as HTMLInputElement).value }))}
                />
              </label>
              <label class="nutrition-inline-label">
                Quantity
                <input
                  type="number"
                  min="0"
                  step="any"
                  placeholder={profile && !manualCalories ? String(profile.serving_size) : ""}
                  value={form.quantity}
                  onInput={e => setForm(s => ({ ...s, quantity: (e.target as HTMLInputElement).value }))}
                />
              </label>
              <label class="nutrition-inline-label">
                Unit
                <input
                  type="text"
                  list="unit-options"
                  value={form.unit}
                  onInput={e => setForm(s => ({ ...s, unit: (e.target as HTMLInputElement).value }))}
                />
              </label>
            </div>
            {profile && (
              <div class="nutrition-suggestions">
                <span>
                  Stored per {profile.serving_size} {profile.serving_unit}
                  {profile.unit_size ? ` · one is ${profile.unit_size} ${profile.unit_size_unit ?? "g"}` : ""}
                </span>
                {units.map(u => (
                  <button
                    key={u}
                    type="button"
                    class={`filter-btn${form.unit === u ? " active" : ""}`}
                    aria-pressed={form.unit === u}
                    onClick={() => setForm(s => ({ ...s, unit: u }))}
                  >
                    {u}
                  </button>
                ))}
              </div>
            )}
            {preview && (
              <p class={preview.ok ? "nutrition-preview" : "inline-error"} aria-live="polite">
                {preview.text}
              </p>
            )}
            {!profile && !manualCalories && !macrosLoading && form.name.trim() && (
              <p class="nutrition-form-hint">
                No stored nutrition for this.{" "}
                <button type="button" class="grocery-product-btn" onClick={() => setManualCalories(true)}>
                  Enter calories manually
                </button>
              </p>
            )}
            <label class="nutrition-manual-toggle">
              <input
                type="checkbox"
                checked={manualCalories}
                onChange={e => setManualCalories((e.target as HTMLInputElement).checked)}
              />
              Enter calories manually (instead of looking up from the macros library)
            </label>
            {manualCalories && (
              <div class="nutrition-form-row">
                <input
                  type="number"
                  placeholder="Calories*"
                  value={form.calories}
                  onInput={e => setForm(s => ({ ...s, calories: (e.target as HTMLInputElement).value }))}
                  required={manualCalories}
                />
                <input
                  type="number"
                  placeholder="Protein (g)"
                  value={form.protein_g}
                  onInput={e => setForm(s => ({ ...s, protein_g: (e.target as HTMLInputElement).value }))}
                />
                <input
                  type="number"
                  placeholder="Carbs (g)"
                  value={form.carbs_g}
                  onInput={e => setForm(s => ({ ...s, carbs_g: (e.target as HTMLInputElement).value }))}
                />
                <input
                  type="number"
                  placeholder="Fat (g)"
                  value={form.fat_g}
                  onInput={e => setForm(s => ({ ...s, fat_g: (e.target as HTMLInputElement).value }))}
                />
              </div>
            )}
            {manualCalories && (
              <div class="nutrition-form-row">
                <input
                  type="number"
                  placeholder="Fiber (g)"
                  value={form.fiber_g}
                  onInput={e => setForm(s => ({ ...s, fiber_g: (e.target as HTMLInputElement).value }))}
                />
                <input
                  type="number"
                  placeholder="Saturated fat (g)"
                  value={form.saturated_fat_g}
                  onInput={e => setForm(s => ({ ...s, saturated_fat_g: (e.target as HTMLInputElement).value }))}
                />
                <input
                  type="number"
                  placeholder="Sodium (mg)"
                  value={form.sodium_mg}
                  onInput={e => setForm(s => ({ ...s, sodium_mg: (e.target as HTMLInputElement).value }))}
                />
              </div>
            )}
            <button type="submit" class="btn-primary" disabled={adding || !form.name.trim() || preview?.ok === false}>
              {adding ? "Logging…" : "Log entry"}
            </button>
          </form>

          {loading && <p class="loading">Loading…</p>}

          {!loading && entries.length === 0 && (
            <p class="nutrition-empty">Nothing logged for {date} yet.</p>
          )}

          {!loading && categoryOrder.map(cat => (
            <div key={cat} class="nutrition-group">
              <h3 class="nutrition-group-title">{cat}</h3>
              <ul class="nutrition-entry-list">
                {grouped[cat].map(entry => (
                  <li key={entry.id} class="nutrition-entry">
                    <div class="nutrition-entry-info">
                      <span class="nutrition-entry-name">{entry.name}</span>
                      {(entry.quantity != null || entry.unit) && (
                        <span class="nutrition-entry-meta">
                          {entry.quantity ?? ""} {entry.unit ?? ""}
                        </span>
                      )}
                      {entry.missing_ingredients && (
                        <span class="nutrition-entry-gap">Not counted: {entry.missing_ingredients.join(", ")}</span>
                      )}
                    </div>
                    <div class="nutrition-entry-macros">
                      <span>{round1(entry.calories)} cal</span>
                      {entry.protein_g != null && <span>{round1(entry.protein_g)}g P</span>}
                      {entry.carbs_g != null && <span>{round1(entry.carbs_g)}g C</span>}
                      {entry.fat_g != null && <span>{round1(entry.fat_g)}g F</span>}
                      {entry.fiber_g != null && <span>{round1(entry.fiber_g)}g fiber</span>}
                      {entry.saturated_fat_g != null && <span>{round1(entry.saturated_fat_g)}g sat fat</span>}
                      {entry.sodium_mg != null && <span>{round1(entry.sodium_mg)}mg Na</span>}
                    </div>
                    <button class="btn-danger nutrition-entry-delete" onClick={() => void handleDeleteEntry(entry.id)}>
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {mode === "macros" && (
        <div>
          {macrosError && <p class="inline-error">{macrosError}</p>}
          <form class="nutrition-add-form" onSubmit={handleSaveMacro}>
            <div class="nutrition-form-row">
              <input
                type="text"
                placeholder="Ingredient name*"
                value={macroForm.name}
                onInput={e => setMacroForm(s => ({ ...s, name: (e.target as HTMLInputElement).value }))}
                disabled={editingMacro !== null}
                required
              />
              <input
                type="number"
                placeholder="Values are per"
                value={macroForm.serving_size}
                onInput={e => setMacroForm(s => ({ ...s, serving_size: (e.target as HTMLInputElement).value }))}
              />
              <input
                type="text"
                placeholder="Unit"
                value={macroForm.serving_unit}
                onInput={e => setMacroForm(s => ({ ...s, serving_unit: (e.target as HTMLInputElement).value }))}
              />
            </div>
            <div class="nutrition-form-row">
              <input
                type="number"
                placeholder="Calories*"
                value={macroForm.calories}
                onInput={e => setMacroForm(s => ({ ...s, calories: (e.target as HTMLInputElement).value }))}
                required
              />
              <input
                type="number"
                placeholder="Protein (g)"
                value={macroForm.protein_g}
                onInput={e => setMacroForm(s => ({ ...s, protein_g: (e.target as HTMLInputElement).value }))}
              />
              <input
                type="number"
                placeholder="Carbs (g)"
                value={macroForm.carbs_g}
                onInput={e => setMacroForm(s => ({ ...s, carbs_g: (e.target as HTMLInputElement).value }))}
              />
              <input
                type="number"
                placeholder="Fat (g)"
                value={macroForm.fat_g}
                onInput={e => setMacroForm(s => ({ ...s, fat_g: (e.target as HTMLInputElement).value }))}
              />
            </div>
            <div class="nutrition-form-row">
              <input
                type="number"
                placeholder="Fiber (g)"
                value={macroForm.fiber_g}
                onInput={e => setMacroForm(s => ({ ...s, fiber_g: (e.target as HTMLInputElement).value }))}
              />
              <input
                type="number"
                placeholder="Saturated fat (g)"
                value={macroForm.saturated_fat_g}
                onInput={e => setMacroForm(s => ({ ...s, saturated_fat_g: (e.target as HTMLInputElement).value }))}
              />
              <input
                type="number"
                placeholder="Sodium (mg)"
                value={macroForm.sodium_mg}
                onInput={e => setMacroForm(s => ({ ...s, sodium_mg: (e.target as HTMLInputElement).value }))}
              />
              <input
                type="number"
                min="0"
                step="any"
                placeholder="Weight of one (g)"
                value={macroForm.unit_size}
                onInput={e => setMacroForm(s => ({ ...s, unit_size: (e.target as HTMLInputElement).value }))}
              />
            </div>
            <div class="nutrition-form-row">
              <input
                type="number"
                min="0"
                step="any"
                placeholder="Usual serving (fills in when logging)"
                value={macroForm.portion_size}
                onInput={e => setMacroForm(s => ({ ...s, portion_size: (e.target as HTMLInputElement).value }))}
              />
              <input
                type="text"
                placeholder="Serving unit"
                value={macroForm.portion_unit}
                onInput={e => setMacroForm(s => ({ ...s, portion_unit: (e.target as HTMLInputElement).value }))}
              />
            </div>
            <div class="nutrition-form-actions">
              <button type="submit" class="btn-primary" disabled={!macroForm.name.trim() || !macroForm.calories}>
                {editingMacro ? "Save changes" : "Add to library"}
              </button>
              {editingMacro && (
                <button
                  type="button"
                  class="btn-secondary"
                  onClick={() => { setEditingMacro(null); setMacroForm(EMPTY_MACRO_FORM); }}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>

          {macrosLoading && <p class="loading">Loading…</p>}
          {!macrosLoading && macrosLibrary.length === 0 && (
            <p class="nutrition-empty">No ingredients in your macros library yet.</p>
          )}
          {!macrosLoading && macrosLibrary.length > 0 && (
            <table class="pantry-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Per</th>
                  <th>Usual serving</th>
                  <th>Calories</th>
                  <th>Protein (g)</th>
                  <th>Carbs (g)</th>
                  <th>Fat (g)</th>
                  <th>Fiber (g)</th>
                  <th>Sat fat (g)</th>
                  <th>Sodium (mg)</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {macrosLibrary.map(m => (
                  <tr key={m.name}>
                    <td>{m.name}</td>
                    <td>{m.serving_size} {m.serving_unit}</td>
                    <td>{m.portion_size ? `${m.portion_size} ${m.portion_unit}` : "—"}</td>
                    <td>{m.calories}</td>
                    <td>{m.protein_g ?? "—"}</td>
                    <td>{m.carbs_g ?? "—"}</td>
                    <td>{m.fat_g ?? "—"}</td>
                    <td>{m.fiber_g ?? "—"}</td>
                    <td>{m.saturated_fat_g ?? "—"}</td>
                    <td>{m.sodium_mg ?? "—"}</td>
                    <td>
                      <div class="row-actions">
                        <button onClick={() => startEditMacro(m)}>Edit</button>
                        <button class="btn-danger" onClick={() => void handleDeleteMacro(m.name)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
