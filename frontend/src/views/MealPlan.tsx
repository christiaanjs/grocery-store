import { useState, useEffect, useRef } from "preact/hooks";
import type { ComponentType } from "preact";
import _FullCalendar from "@fullcalendar/react";
// @fullcalendar/react is a React class component; cast to Preact ComponentType to work with preact/compat aliasing at runtime.
const FullCalendar = _FullCalendar as unknown as ComponentType<Record<string, unknown>>;
import dayGridPlugin from "@fullcalendar/daygrid";
import interactionPlugin from "@fullcalendar/interaction";
import type { DateClickArg } from "@fullcalendar/interaction";
import type { DatesSetArg, EventClickArg, EventInput, EventDropArg } from "@fullcalendar/core";
import { getMealPlan, setMeals, deleteMeals, moveMeal, MEAL_SLOTS, type MealSlot, getMealFeedback, setMealFeedback, logMealToFoodLog, type MealEntryData, type MealFeedback } from "../api.ts";
import { replaceUrl, inferInitialView, localDateStr } from "../hooks/useUrlState.ts";
import { useRefreshOnReturn } from "../hooks/useRefreshOnReturn.ts";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { MealAgenda } from "./MealAgenda.tsx";
import { addDays } from "../agenda.ts";

interface Props {
  onAuthError: (err: unknown) => void;
  initialFrom?: string;
  initialTo?: string;
}

const slotOf = (meal: MealEntryData): MealSlot => meal.slot ?? "dinner";
const slotLabel = (slot: MealSlot) => slot[0]!.toUpperCase() + slot.slice(1);
// The slot offered for a new meal: dinner first, as most plans start there.
const NEW_SLOT_ORDER: MealSlot[] = ["dinner", "lunch", "breakfast", "snack"];

interface ModalState {
  date: string;
  // Slots already used that day.
  taken: MealSlot[];
  existing: MealEntryData | null;
}

interface FormIngredient {
  name: string;
  quantity: string;
  unit: string;
}

function toCalendarEvents(meals: MealEntryData[]): EventInput[] {
  return meals.map(m => ({
    id: `${m.date}|${slotOf(m)}`,
    title: slotOf(m) === "dinner" ? m.name : `${slotLabel(slotOf(m))} · ${m.name}`,
    start: m.date,
    allDay: true,
    classNames: [`meal-slot--${slotOf(m)}`],
    extendedProps: { meal: m, slotIndex: MEAL_SLOTS.indexOf(slotOf(m)) },
  }));
}

export function MealPlan({ onAuthError, initialFrom, initialTo }: Props) {
  const [meals, setMealsState] = useState<MealEntryData[]>([]);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);

  const narrow = useMediaQuery("(max-width: 700px)");
  const params = new URLSearchParams(location.search);
  const shown = { from: params.get("from") ?? initialFrom, to: params.get("to") ?? initialTo };
  const latest = useRef(0);

  // Paging quickly can finish out of order, so only the newest request is shown.
  async function reload(from: string, to: string) {
    const request = ++latest.current;
    const next = await getMealPlan(from, to);
    if (request === latest.current) setMealsState(next);
  }

  // ── Load meals whenever the visible date range changes ─────────────────

  async function showRange(from: string, to: string, urlFrom: string, urlTo: string) {
    replaceUrl({ tab: "meals", filter: "all", search: "", category: undefined, from: urlFrom, to: urlTo });
    setError(null);
    try {
      setRange({ from, to });
      await reload(from, to);
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to load meals");
    }
  }

  function onDatesSet({ startStr, endStr, view }: DatesSetArg) {
    // Use currentStart/currentEnd (canonical month/week boundary) for the URL so refreshing
    // doesn't drift backwards via FullCalendar's overflow padding days.
    void showRange(startStr.slice(0, 10), endStr.slice(0, 10), localDateStr(view.currentStart), localDateStr(view.currentEnd));
  }

  useRefreshOnReturn(() => {
    if (range) reload(range.from, range.to).catch(onAuthError);
  });

  // ── Drag-and-drop: move or swap ────────────────────────────────────────

  async function onEventDrop({ event, oldEvent, revert }: EventDropArg) {
    const meal = (oldEvent.extendedProps as { meal: MealEntryData }).meal;
    const slot = slotOf(meal);
    try {
      await moveMeal({ date: meal.date, slot }, { date: event.startStr.slice(0, 10), slot });
      if (range) await reload(range.from, range.to);
    } catch (err) {
      revert();
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to move meal");
    }
  }

  // ── Open modal for adding / editing ───────────────────────────────────

  const takenOn = (date: string) => meals.filter(m => m.date === date).map(slotOf);

  // Clicking the day adds a meal; clicking a meal edits it.
  function openDay(dateStr: string) {
    const taken = takenOn(dateStr);
    // A full day has nothing to add, so open its dinner.
    const full = NEW_SLOT_ORDER.every(s => taken.includes(s));
    const existing = full ? meals.find(m => m.date === dateStr && slotOf(m) === "dinner") ?? null : null;
    setModal({ date: dateStr, taken, existing });
  }

  function openMeal(meal: MealEntryData) {
    setModal({ date: meal.date, taken: takenOn(meal.date), existing: meal });
  }

  // ── Save from modal ───────────────────────────────────────────────────

  async function onModalSave(
    entry: MealEntryData & { slot: MealSlot },
    feedback: { rating?: number; notes?: string; tags?: string[] } | null,
  ) {
    try {
      const { date, slot } = entry;
      const previous = modal?.existing;
      // Changing the date or slot is a move, so the rating goes with the meal.
      if (previous && (previous.date !== date || slotOf(previous) !== slot)) {
        await moveMeal({ date: previous.date, slot: slotOf(previous) }, { date, slot });
      }
      await setMeals([entry]);
      if (feedback && (feedback.rating !== undefined || feedback.notes || feedback.tags?.length)) {
        await setMealFeedback({ date, slot, ...feedback });
      }
      if (range) await reload(range.from, range.to);
      setModal(null);
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to save meal");
    }
  }

  async function onModalDelete(date: string, slot: MealSlot) {
    try {
      await deleteMeals([date], slot);
      setMealsState(prev => prev.filter(m => m.date !== date || slotOf(m) !== slot));
      setModal(null);
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to delete meal");
    }
  }

  return (
    <div class="meal-plan-view">
      {error && <p class="inline-error">{error}</p>}

      {narrow ? (
        <MealAgenda
          meals={meals}
          initialFrom={shown.from}
          initialTo={shown.to}
          onRange={(from, end) => void showRange(from, addDays(end, -1), from, end)}
          onAdd={openDay}
          onEdit={openMeal}
        />
      ) : (
        <FullCalendar
          plugins={[dayGridPlugin, interactionPlugin]}
          initialView={inferInitialView(shown.from, shown.to)}
          initialDate={shown.from}
          headerToolbar={{ left: "prev,next today", center: "title", right: "dayGridMonth,dayGridWeek" }}
          editable={true}
          events={toCalendarEvents(meals)}
          eventOrder="slotIndex"
          datesSet={onDatesSet}
          eventDrop={onEventDrop}
          dateClick={({ dateStr }: DateClickArg) => openDay(dateStr)}
          eventClick={({ event }: EventClickArg) => openMeal((event.extendedProps as { meal: MealEntryData }).meal)}
          height="auto"
        />
      )}

      {modal && (
        <MealModal
          date={modal.date}
          taken={modal.taken}
          existing={modal.existing}
          onSave={onModalSave}
          onDelete={onModalDelete}
          onClose={() => setModal(null)}
          onAuthError={onAuthError}
        />
      )}
    </div>
  );
}

// ── Meal modal ────────────────────────────────────────────────────────────

interface MealModalProps {
  date: string;
  taken: MealSlot[];
  existing: MealEntryData | null;
  onSave: (entry: MealEntryData & { slot: MealSlot }, feedback: { rating?: number; notes?: string; tags?: string[] } | null) => void;
  onDelete: (date: string, slot: MealSlot) => void;
  onClose: () => void;
  onAuthError: (err: unknown) => void;
}

function MealModal({ date, taken, existing, onSave, onDelete, onClose, onAuthError }: MealModalProps) {
  const savedSlot = existing ? slotOf(existing) : null;
  const [day, setDay] = useState(date);
  const moving = !!existing && day !== date;
  const [slot, setSlot] = useState<MealSlot>(savedSlot ?? NEW_SLOT_ORDER.find(s => !taken.includes(s)) ?? "dinner");
  const [servings, setServings] = useState(existing?.servings != null ? String(existing.servings) : "");
  const [portions, setPortions] = useState("1");
  const [name, setName] = useState(existing?.name ?? "");
  const [ingredients, setIngredients] = useState<FormIngredient[]>(() => {
    if (!existing?.ingredients?.length) return [{ name: "", quantity: "", unit: "" }];
    return existing.ingredients.map(i => ({ name: i.name, quantity: i.quantity != null ? String(i.quantity) : "", unit: i.unit ?? "" }));
  });
  const [steps, setSteps] = useState(() => {
    if (!existing?.steps?.length) return "";
    return existing.steps.join("\n");
  });

  const [feedback, setFeedback] = useState<MealFeedback | null>(null);
  const [fbRating, setFbRating] = useState<number | undefined>(undefined);
  const [fbNotes, setFbNotes] = useState("");
  const [fbTags, setFbTags] = useState("");

  const [logStatus, setLogStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [logMessage, setLogMessage] = useState<string | null>(null);

  async function handleLogToFoodDiary() {
    setLogStatus("loading");
    setLogMessage(null);
    try {
      const result = await logMealToFoodLog(date, { slot: savedSlot!, portions: Number(portions) || 1 });
      const logged = result.entries[0];
      let msg = logged ? `Logged — ${Math.round(logged.calories)} cal` : "Logged";
      if (result.portion) msg += `. ${result.portion.startsWith("No servings") ? "No servings saved, so this is the whole recipe" : result.portion}`;
      if (result.missing_macros_for && result.missing_macros_for.length > 0) {
        msg += ` (no stored macros for: ${result.missing_macros_for.join(", ")})`;
      }
      setLogMessage(msg);
      setLogStatus("success");
    } catch (err) {
      onAuthError(err);
      setLogMessage(err instanceof Error ? err.message : "Failed to log meal");
      setLogStatus("error");
    }
  }

  useEffect(() => {
    if (!existing) return;
    getMealFeedback(date, slotOf(existing))
      .then(fb => {
        if (fb) {
          setFeedback(fb);
          setFbRating(fb.rating);
          setFbNotes(fb.notes ?? "");
          setFbTags(fb.tags?.join(", ") ?? "");
        }
      })
      .catch(onAuthError);
  }, [date, existing]);

  function handleSave() {
    if (!name.trim() || !day) return;
    const cleanedIngredients = ingredients
      .filter(i => i.name.trim())
      .map(i => ({
        name: i.name.trim(),
        ...(i.quantity ? { quantity: Number(i.quantity) } : {}),
        ...(i.unit ? { unit: i.unit.trim() } : {}),
      }));
    const cleanedSteps = steps
      .split("\n")
      .map(s => s.trim())
      .filter(Boolean);
    const tags = fbTags.split(",").map(t => t.trim()).filter(Boolean);
    const feedbackPayload = (fbRating !== undefined || fbNotes.trim() || tags.length)
      ? { rating: fbRating, notes: fbNotes.trim() || undefined, tags: tags.length ? tags : undefined }
      : null;
    onSave(
      {
        date: day,
        slot,
        name: name.trim(),
        servings: Number(servings) > 0 ? Number(servings) : null,
        ingredients: cleanedIngredients,
        steps: cleanedSteps,
      },
      feedbackPayload,
    );
  }

  const STARS = [1, 2, 3, 4, 5];

  return (
    <div class="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="modal">
        <h2>{existing ? "Edit meal" : "Add meal"} — {date}</h2>

        <div class="meal-slot-row">
          <label>
            Meal
            <select value={slot} onChange={e => setSlot((e.target as HTMLSelectElement).value as MealSlot)}>
              {MEAL_SLOTS.map(s => (
                <option key={s} value={s} disabled={!moving && s !== savedSlot && taken.includes(s)}>{slotLabel(s)}</option>
              ))}
            </select>
          </label>
          <label>
            Serves
            <input
              type="number"
              min="0"
              step="any"
              placeholder="default"
              value={servings}
              onInput={e => setServings((e.target as HTMLInputElement).value)}
            />
          </label>
        </div>

        {existing && (
          <>
            <label class="meal-date">
              Date
              <input type="date" value={day} onInput={e => setDay((e.target as HTMLInputElement).value)} />
            </label>
            {moving && <p class="meal-move-hint">Saving moves this meal, swapping with any meal already in that slot.</p>}
          </>
        )}

        <label>Meal name</label>
        <input
          type="text"
          value={name}
          onInput={e => setName((e.target as HTMLInputElement).value)}
          placeholder="e.g. Pasta carbonara"
          autofocus
        />

        <label>Ingredients (for the whole recipe)</label>
        {ingredients.map((ing, idx) => (
          <div key={idx} class="ingredient-row">
            <input
              type="text"
              placeholder="Ingredient"
              value={ing.name}
              onInput={e => {
                const v = (e.target as HTMLInputElement).value;
                setIngredients(prev => prev.map((i, j) => j === idx ? { ...i, name: v } : i));
              }}
            />
            <input
              type="number"
              placeholder="Qty"
              value={ing.quantity}
              onInput={e => {
                const v = (e.target as HTMLInputElement).value;
                setIngredients(prev => prev.map((i, j) => j === idx ? { ...i, quantity: v } : i));
              }}
            />
            <input
              type="text"
              placeholder="Unit"
              value={ing.unit}
              onInput={e => {
                const v = (e.target as HTMLInputElement).value;
                setIngredients(prev => prev.map((i, j) => j === idx ? { ...i, unit: v } : i));
              }}
            />
            {ingredients.length > 1 && (
              <button onClick={() => setIngredients(prev => prev.filter((_, j) => j !== idx))}>✕</button>
            )}
          </div>
        ))}
        <button class="add-ingredient-btn" onClick={() => setIngredients(prev => [...prev, { name: "", quantity: "", unit: "" }])}>
          + Add ingredient
        </button>

        <label>Steps (one per line)</label>
        <textarea
          value={steps}
          onInput={e => setSteps((e.target as HTMLTextAreaElement).value)}
          placeholder={"Cook pasta al dente\nFry guanciale until crispy\n…"}
        />

        {existing && !!existing.ingredients?.length && (
          <div class="meal-log-section">
            <label class="meal-portions">
              Servings eaten
              <input
                type="number"
                min="0"
                step="any"
                value={portions}
                onInput={e => setPortions((e.target as HTMLInputElement).value)}
              />
            </label>
            <button
              type="button"
              class="btn-secondary"
              onClick={() => void handleLogToFoodDiary()}
              disabled={logStatus === "loading"}
            >
              {logStatus === "loading" ? "Logging…" : `Log to food diary (${date})`}
            </button>
            {logMessage && (
              <p class={logStatus === "error" ? "inline-error" : "nutrition-relog-result"}>{logMessage}</p>
            )}
          </div>
        )}

        {existing && (
          <details class="feedback-section" open={!!feedback}>
            <summary>Feedback{feedback ? ` · ${"★".repeat(feedback.rating ?? 0)}` : ""}</summary>
            <div class="feedback-body">
              <label>Rating</label>
              <div class="star-rating">
                {STARS.map(s => (
                  <button
                    key={s}
                    class={`star${fbRating !== undefined && s <= fbRating ? " filled" : ""}`}
                    onClick={() => setFbRating(prev => prev === s ? undefined : s)}
                    type="button"
                    aria-label={`${s} star${s !== 1 ? "s" : ""}`}
                  >★</button>
                ))}
              </div>
              <label>Notes</label>
              <textarea
                value={fbNotes}
                onInput={e => setFbNotes((e.target as HTMLTextAreaElement).value)}
                placeholder="What worked well? What to change next time?"
                rows={3}
              />
              <label>Tags (comma-separated)</label>
              <input
                type="text"
                value={fbTags}
                onInput={e => setFbTags((e.target as HTMLInputElement).value)}
                placeholder="family_favorite, quick, would_repeat"
              />
            </div>
          </details>
        )}

        <div class="modal-footer">
          {existing && (
            <button class="btn-danger" onClick={() => onDelete(date, savedSlot!)}>Delete</button>
          )}
          <button class="btn-secondary" onClick={onClose}>Cancel</button>
          <button class="btn-primary" onClick={handleSave} disabled={!name.trim() || !day}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
