// Importing a day of Strava activities, on the Targets tab. Importing again replaces them.
import { useEffect, useRef, useState } from "preact/hooks";
import { getActivityDay, getStravaStatus, importStravaDay, type ActivityDay, type StravaStatus } from "../api.ts";
import { localDateStr } from "../hooks/useUrlState.ts";

export function ActivityImport({ onAuthError }: { onAuthError: (err: unknown) => void }) {
  const [status, setStatus] = useState<StravaStatus | null>(null);
  const [date, setDate] = useState(() => localDateStr(new Date()));
  const [day, setDay] = useState<ActivityDay | null>(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef(date);
  shown.current = date;

  function report(err: unknown) {
    onAuthError(err);
    setError(err instanceof Error ? err.message : "Something went wrong");
  }

  useEffect(() => {
    getStravaStatus().then(setStatus).catch(report);
  }, []);

  async function load(of: string) {
    const next = await getActivityDay(of);
    if (shown.current === of) setDay(next); // the date may have changed meanwhile
  }

  useEffect(() => {
    setDay(null);
    setMessage(null);
    setError(null);
    if (date) load(date).catch(report);
  }, [date]);

  async function run() {
    setImporting(true);
    setMessage(null);
    setError(null);
    try {
      const { imported, without_calories } = await importStravaDay(date);
      await load(date);
      const skipped = without_calories.length > 0 ? ` No calories for: ${without_calories.join(", ")}.` : "";
      setMessage(`Imported ${imported} ${imported === 1 ? "activity" : "activities"}.${skipped}`);
    } catch (err) {
      report(err);
    } finally {
      setImporting(false);
    }
  }

  return (
    <section class="targets-card">
      <h2>Activity</h2>
      {status && !status.connected ? (
        <p class="grocery-price-note">
          {status.configured
            ? "Connect Strava under Integrations to import activities. You can also add them by hand on the Nutrition tab."
            : "Strava isn't set up on this server. Add activities by hand on the Nutrition tab."}
        </p>
      ) : (
        status && (
          <>
            <div class="targets-household">
              <label>
                Day
                <input type="date" value={date} onInput={(e) => setDate((e.target as HTMLInputElement).value)} />
              </label>
              <button type="button" class="btn-primary" onClick={() => void run()} disabled={importing || !date}>
                {importing ? "Importing…" : day?.entries.some((e) => e.source === "strava") ? "Re-import from Strava" : "Import from Strava"}
              </button>
            </div>
            <p class="grocery-price-note">
              Importing replaces the day's Strava activities; ones added by hand stay.
              {status.retention_days !== null &&
                ` Imports are deleted after ${status.retention_days} day${status.retention_days === 1 ? "" : "s"}.`}
            </p>
          </>
        )
      )}
      {message && <p class="grocery-price-note">{message}</p>}
      {error && <p class="inline-error">{error}</p>}
      {day && day.entries.length > 0 && (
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
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
