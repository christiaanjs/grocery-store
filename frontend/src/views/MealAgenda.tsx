import { useState, useEffect } from "preact/hooks";
import { MEAL_SLOTS, type MealSlot, type MealEntryData } from "../api.ts";
import { localDateStr } from "../hooks/useUrlState.ts";
import { addDays, agendaDates, initialAgenda, type AgendaView } from "../agenda.ts";

interface Props {
  meals: MealEntryData[];
  initialFrom?: string;
  initialTo?: string;
  /** Called with the first date shown and the day after the last. */
  onRange: (from: string, end: string) => void;
  onAdd: (date: string) => void;
  onEdit: (meal: MealEntryData) => void;
}

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(undefined, options);
const slotIndex = (meal: MealEntryData) => MEAL_SLOTS.indexOf(meal.slot ?? "dinner");

/** The meal plan as a list of days, for screens too narrow for a calendar grid. */
export function MealAgenda({ meals, initialFrom, initialTo, onRange, onAdd, onEdit }: Props) {
  const today = localDateStr(new Date());
  const [{ view, anchor }, setShown] = useState(() => initialAgenda(initialFrom, initialTo, today));
  const dates = agendaDates(view, anchor);
  const first = dates[0]!;
  const end = addDays(dates[dates.length - 1]!, 1);

  useEffect(() => onRange(first, end), [first, end]);

  const show = (next: AgendaView, date: string) => setShown({ view: next, anchor: date });
  const step = view === "day" ? 1 : 7;
  const short = { day: "numeric", month: "short" } as const;
  const title =
    view === "day"
      ? format(anchor, { weekday: "long", ...short })
      : `${format(first, short)} – ${format(dates[6]!, short)}`;

  return (
    <div class="agenda">
      <div class="agenda-toolbar">
        <button type="button" aria-label={`Previous ${view}`} onClick={() => show(view, addDays(anchor, -step))}>‹</button>
        <h2 aria-live="polite">{title}</h2>
        <button type="button" aria-label={`Next ${view}`} onClick={() => show(view, addDays(anchor, step))}>›</button>
      </div>
      <div class="agenda-toolbar">
        {(["day", "week"] as const).map(v => (
          <button
            key={v}
            type="button"
            class={`agenda-view${view === v ? " active" : ""}`}
            aria-pressed={view === v}
            onClick={() => show(v, anchor)}
          >
            {v === "day" ? "Day" : "Week"}
          </button>
        ))}
        <button type="button" onClick={() => show(view, today)}>Today</button>
      </div>

      {dates.map(date => {
        const onDay = meals.filter(m => m.date === date).sort((a, b) => slotIndex(a) - slotIndex(b));
        return (
          <section key={date} class={`agenda-day${date === today ? " agenda-day--today" : ""}`}>
            <header>
              {view === "week" ? (
                <button type="button" class="agenda-day-name" onClick={() => show("day", date)}>
                  {format(date, { weekday: "short", ...short })}
                  {date === today && <small>Today</small>}
                </button>
              ) : (
                <span class="agenda-day-name">{date === today ? "Today" : "Meals"}</span>
              )}
              {onDay.length < MEAL_SLOTS.length && (
                <button type="button" class="agenda-add" aria-label={`Add a meal on ${format(date, short)}`} onClick={() => onAdd(date)}>
                  + Add
                </button>
              )}
            </header>
            {onDay.length === 0 && <p class="agenda-empty">Nothing planned</p>}
            {onDay.map(meal => {
              const slot: MealSlot = meal.slot ?? "dinner";
              return (
                <button key={slot} type="button" class={`agenda-meal meal-slot--${slot}`} onClick={() => onEdit(meal)}>
                  <small>{slot}</small>
                  <span>{meal.name}</span>
                  {view === "day" && !!meal.ingredients?.length && (
                    <span class="agenda-detail">
                      {meal.ingredients.map(i => [i.quantity, i.unit, i.name].filter(Boolean).join(" ")).join(", ")}
                    </span>
                  )}
                  {view === "day" && !!meal.steps?.length && (
                    <ol class="agenda-detail">
                      {meal.steps.map((s, i) => <li key={i}>{s}</li>)}
                    </ol>
                  )}
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
