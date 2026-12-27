import { useState, useEffect } from "preact/hooks";
import {
  evaluatePlan,
  getPlanTargets,
  setPlanTargets,
  type NutrientRange,
  type NutritionTotals,
  type PlanEvaluation,
  type PlanTargets,
  type TargetStatus,
} from "../api.ts";
import { localDateStr } from "../hooks/useUrlState.ts";
import { ActivityImport } from "./ActivityImport.tsx";

const NUTRIENTS: { key: keyof NutritionTotals; label: string; unit: string }[] = [
  { key: "calories", label: "Calories", unit: "kcal" },
  { key: "protein_g", label: "Protein", unit: "g" },
  { key: "carbs_g", label: "Carbs", unit: "g" },
  { key: "fat_g", label: "Fat", unit: "g" },
  { key: "saturated_fat_g", label: "Sat. fat", unit: "g" },
  { key: "fiber_g", label: "Fibre", unit: "g" },
  { key: "sodium_mg", label: "Sodium", unit: "mg" },
];

const STATUS_MARK: Record<TargetStatus, string> = { below: "▼", within: "✓", above: "▲", unknown: "?" };

interface Form {
  ranges: Record<string, { min: string; max: string }>;
  budget: string;
  servings: string;
  base: { min: string; max: string };
}

const text = (n: number | undefined) => (n === undefined ? "" : String(n));
const number = (s: string) => (s.trim() === "" ? undefined : Number(s));

function toForm(targets: PlanTargets): Form {
  return {
    ranges: Object.fromEntries(
      NUTRIENTS.map(({ key }) => [key, { min: text(targets.per_day[key]?.min), max: text(targets.per_day[key]?.max) }]),
    ),
    budget: text(targets.budget_per_week),
    servings: text(targets.servings),
    base: { min: text(targets.base_calories?.min), max: text(targets.base_calories?.max) },
  };
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return localDateStr(d);
}

const dayName = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

interface Props {
  onAuthError: (err: unknown) => void;
}

export function Targets({ onAuthError }: Props) {
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [from, setFrom] = useState(() => localDateStr(new Date()));
  const [to, setTo] = useState(() => addDays(localDateStr(new Date()), 6));
  const [result, setResult] = useState<PlanEvaluation | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function report(err: unknown, fallback: string) {
    onAuthError(err);
    setError(err instanceof Error ? err.message : fallback);
  }

  useEffect(() => {
    getPlanTargets()
      .then((targets) => setForm(toForm(targets)))
      .catch((err: unknown) => report(err, "Failed to load targets"));
  }, []);

  async function evaluate() {
    setEvaluating(true);
    setError(null);
    setResult(null);
    try {
      setResult(await evaluatePlan(from, to));
    } catch (err) {
      report(err, "Failed to evaluate the plan");
    } finally {
      setEvaluating(false);
    }
  }

  async function save(e: Event) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const per_day = Object.fromEntries(
        NUTRIENTS.map(({ key }) => {
          const range: NutrientRange = { min: number(form.ranges[key]!.min), max: number(form.ranges[key]!.max) };
          return [key, range.min === undefined && range.max === undefined ? null : range];
        }),
      );
      const base: NutrientRange = { min: number(form.base.min), max: number(form.base.max) };
      const targets = await setPlanTargets({
        per_day,
        base_calories: base.min === undefined && base.max === undefined ? null : base,
        budget_per_week: number(form.budget) ?? null,
        servings: number(form.servings) ?? null,
      });
      setForm(toForm(targets));
      setSaved(true);
      if (result) await evaluate();
    } catch (err) {
      report(err, "Failed to save targets");
    } finally {
      setSaving(false);
    }
  }

  function setRange(key: string, bound: "min" | "max", value: string) {
    setSaved(false);
    setForm((f) => f && { ...f, ranges: { ...f.ranges, [key]: { ...f.ranges[key]!, [bound]: value } } });
  }

  function renderDays(evaluation: PlanEvaluation) {
    return (
      <div class="targets-scroll">
        <table class="targets-table">
          <thead>
            <tr>
              <th>Per person</th>
              {NUTRIENTS.map((n) => <th key={n.key}>{n.label} <small>{n.unit}</small></th>)}
            </tr>
          </thead>
          <tbody>
            {evaluation.days.map((day) => (
              <tr key={day.date}>
                <th>
                  {dayName(day.date)}
                  <small>{day.slots.join(", ")}</small>
                </th>
                {NUTRIENTS.map((n) => {
                  const status = day.against_targets[n.key];
                  const partial = day.incomplete.includes(n.key);
                  return (
                    <td
                      key={n.key}
                      class={status ? `target--${status}` : ""}
                      title={[status && `${status} target`, partial && "at least this much: some values are missing"]
                        .filter(Boolean)
                        .join("; ")}
                    >
                      {partial ? "≥ " : ""}{Math.round(day.per_person[n.key])}
                      {status && <span class="target-mark" aria-label={status}>{STATUS_MARK[status]}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  function renderShopping(shopping: PlanEvaluation["shopping"]) {
    if ("unavailable" in shopping) {
      return <p class="grocery-price-note">{shopping.unavailable} — choose one under Integrations to see costs.</p>;
    }
    return (
      <>
        <p>
          <strong>${shopping.total.toFixed(2)}</strong> to shop for this plan
          {shopping.store ? ` at ${shopping.store}` : ""}
          {shopping.budget !== undefined && (
            <span class={`budget-badge target--${shopping.against_budget === "over" ? "above" : shopping.against_budget}`}>
              {shopping.against_budget === "over"
                ? `Over the $${shopping.budget.toFixed(2)} budget`
                : shopping.against_budget === "within"
                ? `Within the $${shopping.budget.toFixed(2)} budget`
                : `$${shopping.budget.toFixed(2)} budget: can't tell, some items are unpriced`}
            </span>
          )}
        </p>
        {shopping.unpriced.length > 0 && <p class="grocery-price-note">Not priced: {shopping.unpriced.join(", ")}</p>}
        {shopping.notes.length > 0 && <p class="grocery-price-note">{shopping.notes.join(" · ")}</p>}
      </>
    );
  }

  return (
    <div class="targets-view">
      {error && <p class="inline-error">{error}</p>}

      <section class="targets-card">
        <h2>Daily targets</h2>
        <p class="grocery-price-note">Per person, per day. Leave a box empty for no limit.</p>
        {!form ? (
          <p class="grocery-price-note">Loading…</p>
        ) : (
          <form onSubmit={save}>
            <div class="targets-form">
              <span />
              <span class="targets-form-head">Min</span>
              <span class="targets-form-head">Max</span>
              {NUTRIENTS.map((n) => (
                <>
                  <span key={n.key}>{n.label} <small>{n.unit}</small></span>
                  {(["min", "max"] as const).map((bound) => (
                    <input
                      key={`${n.key}-${bound}`}
                      type="number"
                      min="0"
                      step="any"
                      aria-label={`${n.label} ${bound}`}
                      value={form.ranges[n.key]![bound]}
                      onInput={(e) => setRange(n.key, bound, (e.target as HTMLInputElement).value)}
                    />
                  ))}
                </>
              ))}
              <span>Base calories <small>kcal, before activity</small></span>
              {(["min", "max"] as const).map((bound) => (
                <input
                  key={`base-${bound}`}
                  type="number"
                  min="0"
                  step="any"
                  aria-label={`Base calories ${bound}`}
                  value={form.base[bound]}
                  onInput={(e) => {
                    setSaved(false);
                    const value = (e.target as HTMLInputElement).value;
                    setForm((f) => f && { ...f, base: { ...f.base, [bound]: value } });
                  }}
                />
              ))}
            </div>
            <p class="grocery-price-note">
              Base calories are optional. The Nutrition tab can use them, plus some of your activity, in place of Calories.
            </p>
            <div class="targets-household">
              <label>
                Weekly grocery budget ($)
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={form.budget}
                  onInput={(e) => setForm({ ...form, budget: (e.target as HTMLInputElement).value })}
                />
              </label>
              <label>
                People a meal feeds
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={form.servings}
                  onInput={(e) => setForm({ ...form, servings: (e.target as HTMLInputElement).value })}
                />
              </label>
              <button type="submit" class="btn-primary" disabled={saving}>{saving ? "Saving…" : "Save targets"}</button>
              {saved && <span class="grocery-price-note">Saved</span>}
            </div>
          </form>
        )}
      </section>

      <ActivityImport onAuthError={onAuthError} />

      <section class="targets-card">
        <h2>Check the plan</h2>
        <div class="targets-household">
          <label>
            From
            <input type="date" value={from} onInput={(e) => setFrom((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            To
            <input type="date" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} />
          </label>
          <button type="button" class="btn-primary" onClick={() => void evaluate()} disabled={evaluating || !from || !to}>
            {evaluating ? "Checking…" : "Evaluate"}
          </button>
        </div>

        {result && (
          <>
            {renderDays(result)}
            <p class="grocery-price-note">
              ✓ within · ▲ above · ▼ below · ? can't tell · ≥ some values are missing. Only planned meals are counted.
            </p>

            <h3>Shopping</h3>
            {renderShopping(result.shopping)}
            {result.assumed_in_pantry.length > 0 && (
              <p class="grocery-price-note">Already in the pantry: {result.assumed_in_pantry.join(", ")}</p>
            )}

            <h3>Meals</h3>
            <div class="targets-scroll">
              <table class="targets-table">
                <thead>
                  <tr><th>Meal</th><th>Serves</th><th>kcal each</th><th>Ingredient cost</th><th>Not counted</th></tr>
                </thead>
                <tbody>
                  {result.meals.map((m) => (
                    <tr key={`${m.date}|${m.slot}`}>
                      <th>{m.name}<small>{dayName(m.date)} · {m.slot}</small></th>
                      <td>{m.servings}</td>
                      <td>{m.incomplete.includes("calories") ? "≥ " : ""}{Math.round(m.per_person.calories)}</td>
                      <td>
                        {/* Zero with gaps means nothing could be costed, not that it's free. */}
                        {m.ingredient_cost === undefined || (m.ingredient_cost === 0 && !!m.not_costed?.length)
                          ? "—"
                          : `$${m.ingredient_cost.toFixed(2)}`}
                        {!!m.not_costed?.length && <small>without {m.not_costed.join(", ")}</small>}
                      </td>
                      <td class="targets-gaps">{m.not_counted.join(", ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
