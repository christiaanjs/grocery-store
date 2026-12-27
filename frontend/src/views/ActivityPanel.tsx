// The day's calorie target and the activity that adds to it, on the Nutrition tab.
// Strava activities are imported here; importing a day again replaces them.
import { useState } from "preact/hooks";
import {
  deleteActivity,
  importStravaDay,
  logActivity,
  setActivitySettings,
  type ActivityDay,
  type NutrientRange,
  type StravaStatus,
} from "../api.ts";

function describeRange(range: NutrientRange): string {
  const { min, max } = range;
  if (min !== undefined && max !== undefined) return `${Math.round(min)}–${Math.round(max)}`;
  return min !== undefined ? `at least ${Math.round(min)}` : `at most ${Math.round(max ?? 0)}`;
}

interface Props {
  day: ActivityDay;
  // The ordinary calorie target, used while the base target is off.
  fixedTarget: NutrientRange | undefined;
  logged: number | undefined;
  strava: StravaStatus | null; // null until known
  onChange: () => Promise<void>;
  onAuthError: (err: unknown) => void;
}

export function ActivityPanel({ day, fixedTarget, logged, strava, onChange, onAuthError }: Props) {
  const [name, setName] = useState("");
  const [calories, setCalories] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const usingBase = day.use_base_target && day.calorie_target !== undefined;
  const target = usingBase ? day.calorie_target : fixedTarget;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChange();
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function importFromStrava() {
    setImporting(true);
    setMessage(null);
    await run(async () => {
      const { imported, without_calories } = await importStravaDay(day.date);
      const skipped = without_calories.length > 0 ? ` No calories for: ${without_calories.join(", ")}.` : "";
      setMessage(`Imported ${imported} ${imported === 1 ? "activity" : "activities"}.${skipped}`);
    });
    setImporting(false);
  }

  function add(e: Event) {
    e.preventDefault();
    void run(async () => {
      await logActivity(day.date, name, Number(calories));
      setName("");
      setCalories("");
    });
  }

  return (
    <div class="nutrition-group">
      <h3 class="nutrition-group-title">Activity and calorie target</h3>

      {target ? (
        <p>
          Target <strong>{describeRange(target)} kcal</strong>
          {logged !== undefined && ` · ${Math.round(logged)} logged`}
          {usingBase && day.base_calories && (
            <span class="nutrition-form-hint">
              {" "}(base {describeRange(day.base_calories)} + {Math.round(day.calorie_share * 100)}% of{" "}
              {Math.round(day.activity_calories)} = {day.eaten_back})
            </span>
          )}
        </p>
      ) : (
        <p class="nutrition-form-hint">No calorie target set. Add one under Targets.</p>
      )}

      <label class="nutrition-manual-toggle">
        <input
          type="checkbox"
          checked={day.use_base_target}
          disabled={busy || (!day.base_calories && !day.use_base_target)}
          onChange={(e) =>
            void run(() => setActivitySettings({ use_base_target: (e.target as HTMLInputElement).checked }))
          }
        />
        Use base calories plus activity
        {!day.base_calories && " (set base calories under Targets first)"}
      </label>

      <label class="nutrition-inline-label">
        Activity calories eaten back (%)
        <input
          type="number"
          min="0"
          max="100"
          step="5"
          disabled={busy}
          value={Math.round(day.calorie_share * 100)}
          onChange={(e) => {
            const percent = Number((e.target as HTMLInputElement).value);
            void run(() => setActivitySettings({ calorie_share: percent / 100 }));
          }}
        />
      </label>

      {day.entries.length > 0 && (
        <ul class="nutrition-entry-list">
          {day.entries.map((entry) => (
            <li key={entry.id} class="nutrition-entry">
              <div class="nutrition-entry-info">
                <span class="nutrition-entry-name">{entry.name}</span>
                <span class="nutrition-entry-meta">{entry.source === "strava" ? "from Strava" : "entered by hand"}</span>
              </div>
              <div class="nutrition-entry-macros">
                <span>{Math.round(entry.calories)} cal</span>
              </div>
              <button
                type="button"
                class="btn-danger nutrition-entry-delete"
                disabled={busy}
                onClick={() => void run(() => deleteActivity(entry.id))}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <form class="nutrition-form-row" onSubmit={add}>
        <input
          type="text"
          aria-label="Activity"
          placeholder="Activity (e.g. run)"
          value={name}
          onInput={(e) => setName((e.target as HTMLInputElement).value)}
        />
        <input
          type="number"
          min="1"
          step="any"
          required
          aria-label="Activity calories"
          placeholder="Calories burned"
          value={calories}
          onInput={(e) => setCalories((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="btn-secondary" disabled={busy || !calories}>Add activity</button>
      </form>

      {strava?.connected && (
        <>
          <button type="button" class="btn-secondary" disabled={busy} onClick={() => void importFromStrava()}>
            {importing
              ? "Importing…"
              : day.entries.some((entry) => entry.source === "strava")
              ? "Re-import from Strava"
              : "Import from Strava"}
          </button>
          <p class="nutrition-form-hint">
            Importing replaces this day's Strava activities; ones added by hand stay.
            {strava.retention_days !== null &&
              ` Imports are deleted after ${strava.retention_days} day${strava.retention_days === 1 ? "" : "s"}.`}
          </p>
        </>
      )}
      {strava?.configured && !strava.connected && (
        <p class="nutrition-form-hint">Connect Strava under Integrations to import activities.</p>
      )}
      {message && <p class="nutrition-relog-result">{message}</p>}
      {error && <p class="inline-error">{error}</p>}
    </div>
  );
}
