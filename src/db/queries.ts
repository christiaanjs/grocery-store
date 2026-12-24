import type { FoodLogEntry, IngredientMacros, MealEntry, MealFeedback, MealIngredient, PantryItem, Preference, PreferenceHistory, User, MealSlot } from "../types.ts";
import { MEAL_SLOTS } from "../../types/shared.ts";

import { IngredientNames, nameKey } from "../../types/ingredients.ts";

// ── Users / households ───────────────────────────────────────────────────

export async function getUser(db: D1Database, id: string): Promise<User | null> {
  return db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<User>();
}

export async function createUserWithHousehold(
  db: D1Database,
  userId: string,
  email: string | null,
): Promise<string> {
  const householdId = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db
      .prepare("INSERT INTO households (id, name, created_at) VALUES (?, ?, ?)")
      .bind(householdId, "My Household", now),
    db
      .prepare("INSERT INTO users (id, email, household_id, created_at) VALUES (?, ?, ?, ?)")
      .bind(userId, email, householdId, now),
  ]);
  return householdId;
}

export async function getUserByEmail(db: D1Database, email: string): Promise<User | null> {
  return db.prepare("SELECT * FROM users WHERE email = ?").bind(email.toLowerCase()).first<User>();
}

export async function updateUserEmail(db: D1Database, userId: string, email: string): Promise<void> {
  await db
    .prepare("UPDATE users SET email = ? WHERE id = ? AND email IS NULL")
    .bind(email.toLowerCase(), userId)
    .run();
}

// ── OAuth identities ─────────────────────────────────────────────────────

export interface OAuthIdentityRow {
  provider: string;
  provider_id: string;
  user_id: string;
  created_at: number;
}

export async function getIdentity(
  db: D1Database,
  provider: string,
  providerId: string,
): Promise<OAuthIdentityRow | null> {
  return db
    .prepare("SELECT * FROM oauth_identities WHERE provider = ? AND provider_id = ?")
    .bind(provider, providerId)
    .first<OAuthIdentityRow>();
}

export async function linkIdentity(
  db: D1Database,
  provider: string,
  providerId: string,
  userId: string,
): Promise<void> {
  await db
    .prepare(
      "INSERT OR IGNORE INTO oauth_identities (provider, provider_id, user_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(provider, providerId, userId, Date.now())
    .run();
}

export async function createUserWithIdentity(
  db: D1Database,
  provider: string,
  providerId: string,
  email: string | null,
): Promise<string> {
  const userId = crypto.randomUUID();
  const householdId = crypto.randomUUID();
  const now = Date.now();
  const normalizedEmail = email ? email.toLowerCase() : null;
  await db.batch([
    db
      .prepare("INSERT INTO households (id, name, created_at) VALUES (?, ?, ?)")
      .bind(householdId, "My Household", now),
    db
      .prepare("INSERT INTO users (id, email, household_id, created_at) VALUES (?, ?, ?, ?)")
      .bind(userId, normalizedEmail, householdId, now),
    db
      .prepare(
        "INSERT INTO oauth_identities (provider, provider_id, user_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .bind(provider, providerId, userId, now),
  ]);
  return userId;
}

export async function getOrCreateHousehold(db: D1Database, userId: string): Promise<string> {
  const user = await getUser(db, userId);
  if (user) return user.household_id;
  return createUserWithHousehold(db, userId, null);
}

// ── Pantry ───────────────────────────────────────────────────────────────

export async function listPantryItems(
  db: D1Database,
  householdId: string,
  opts: { category?: string; inStock?: boolean } = {},
): Promise<PantryItem[]> {
  let query = "SELECT * FROM pantry_items WHERE household_id = ?";
  const bindings: unknown[] = [householdId];

  if (opts.category !== undefined) {
    query += " AND category = ?";
    bindings.push(opts.category);
  }
  if (opts.inStock !== undefined) {
    query += " AND in_stock = ?";
    bindings.push(opts.inStock ? 1 : 0);
  }
  query += " ORDER BY name";

  const result = await db
    .prepare(query)
    .bind(...bindings)
    .all<PantryItem>();
  return result.results;
}

export async function upsertPantryItem(
  db: D1Database,
  householdId: string,
  item: {
    name: string;
    category?: string | null;
    quantity?: number | null;
    unit?: string | null;
    inStock?: boolean;
    keepInStock?: boolean;
  },
): Promise<PantryItem> {
  const now = Date.now();
  const names = await loadIngredientNames(db, householdId);
  const existing = names.pick(item.name, await listPantryItems(db, householdId), (p) => p.name);

  if (existing) {
    await db
      .prepare(
        "UPDATE pantry_items SET category = ?, quantity = ?, unit = ?, in_stock = ?, keep_in_stock = ?, updated_at = ? WHERE id = ?",
      )
      .bind(
        item.category !== undefined ? item.category : existing.category,
        item.quantity !== undefined ? item.quantity : existing.quantity,
        item.unit !== undefined ? item.unit : existing.unit,
        item.inStock !== undefined ? (item.inStock ? 1 : 0) : existing.in_stock,
        item.keepInStock !== undefined ? (item.keepInStock ? 1 : 0) : existing.keep_in_stock,
        now,
        existing.id,
      )
      .run();
    const updated = await db
      .prepare("SELECT * FROM pantry_items WHERE id = ?")
      .bind(existing.id)
      .first<PantryItem>();
    return updated!;
  }

  const id = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO pantry_items (id, household_id, name, category, quantity, unit, in_stock, keep_in_stock, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      id,
      householdId,
      item.name,
      item.category ?? null,
      item.quantity ?? null,
      item.unit ?? null,
      item.inStock !== undefined ? (item.inStock ? 1 : 0) : 1,
      item.keepInStock !== undefined ? (item.keepInStock ? 1 : 0) : 0,
      now,
    )
    .run();

  return {
    id,
    household_id: householdId,
    name: item.name,
    category: item.category ?? null,
    quantity: item.quantity ?? null,
    unit: item.unit ?? null,
    in_stock: (item.inStock !== false ? 1 : 0) as 0 | 1,
    keep_in_stock: (item.keepInStock ? 1 : 0) as 0 | 1,
    updated_at: now,
  };
}

export async function listPantryCategories(
  db: D1Database,
  householdId: string,
): Promise<string[]> {
  const result = await db
    .prepare(
      "SELECT DISTINCT category FROM pantry_items WHERE household_id = ? AND category IS NOT NULL ORDER BY category",
    )
    .bind(householdId)
    .all<{ category: string }>();
  return result.results.map((r) => r.category);
}

export async function deletePantryItem(
  db: D1Database,
  householdId: string,
  name: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM pantry_items WHERE household_id = ? AND name = ?")
    .bind(householdId, name)
    .run();
  return result.meta.changes > 0;
}

// Returns false if there's no such item, or another one already has the new name.
export async function renamePantryItem(
  db: D1Database,
  householdId: string,
  name: string,
  newName: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE pantry_items SET name = ?1, updated_at = ?2 WHERE household_id = ?3 AND lower(name) = lower(?4)
       AND NOT EXISTS (SELECT 1 FROM pantry_items WHERE household_id = ?3 AND lower(name) = lower(?1) AND lower(name) <> lower(?4))`,
    )
    .bind(newName, Date.now(), householdId, name)
    .run();
  return result.meta.changes > 0;
}

export async function markPantryItemsOut(
  db: D1Database,
  householdId: string,
  names: string[],
): Promise<number> {
  if (names.length === 0) return 0;
  const known = await loadIngredientNames(db, householdId);
  const keys = [...new Set(names.flatMap((n) => known.keys(n)))];
  const placeholders = keys.map(() => "?").join(", ");
  const result = await db
    .prepare(
      `UPDATE pantry_items SET in_stock = 0, updated_at = ? WHERE household_id = ? AND lower(name) IN (${placeholders})`,
    )
    .bind(Date.now(), householdId, ...keys)
    .run();
  return result.meta.changes;
}

// ── Meals ────────────────────────────────────────────────────────────────

export interface MealKey {
  date: string;
  slot: MealSlot;
}

export interface MealWrite extends MealKey {
  name: string;
  // Fields left undefined keep their stored value; servings: null clears it.
  ingredients?: MealIngredient[];
  steps?: string[];
  servings?: number | null;
}

const SLOT_ORDER = `CASE slot ${MEAL_SLOTS.map((slot, i) => `WHEN '${slot}' THEN ${i}`).join(" ")} END`;

export async function getMealEntries(
  db: D1Database,
  householdId: string,
  dateFrom: string,
  dateTo: string,
): Promise<MealEntry[]> {
  const result = await db
    .prepare(
      `SELECT * FROM meal_entries WHERE household_id = ? AND date >= ? AND date <= ? ORDER BY date, ${SLOT_ORDER}`,
    )
    .bind(householdId, dateFrom, dateTo)
    .all<MealEntry>();
  return result.results;
}

export async function getMealEntry(db: D1Database, householdId: string, key: MealKey): Promise<MealEntry | null> {
  return db
    .prepare("SELECT * FROM meal_entries WHERE household_id = ? AND date = ? AND slot = ?")
    .bind(householdId, key.date, key.slot)
    .first<MealEntry>();
}

export async function getMealEntriesByDates(
  db: D1Database,
  householdId: string,
  dates: string[],
): Promise<MealEntry[]> {
  if (dates.length === 0) return [];
  const placeholders = dates.map(() => "?").join(", ");
  const result = await db
    .prepare(
      `SELECT * FROM meal_entries WHERE household_id = ? AND date IN (${placeholders}) ORDER BY date, ${SLOT_ORDER}`,
    )
    .bind(householdId, ...dates)
    .all<MealEntry>();
  return result.results;
}

/** Writes and clears in one transaction. A clear without a slot empties the whole day. */
export async function batchSetMealEntries(
  db: D1Database,
  householdId: string,
  entries: MealWrite[],
  clear: { date: string; slot?: MealSlot }[] = [],
): Promise<MealEntry[]> {
  const now = Date.now();
  const statements: D1PreparedStatement[] = entries.map((e) =>
    db
      .prepare(
        `INSERT INTO meal_entries (id, household_id, date, slot, name, ingredients, steps, servings, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(household_id, date, slot) DO UPDATE SET
           name = excluded.name,
           ingredients = COALESCE(excluded.ingredients, meal_entries.ingredients),
           steps = COALESCE(excluded.steps, meal_entries.steps),
           servings = CASE WHEN ? THEN meal_entries.servings ELSE excluded.servings END`,
      )
      .bind(
        crypto.randomUUID(),
        householdId,
        e.date,
        e.slot,
        e.name,
        e.ingredients ? JSON.stringify(e.ingredients) : null,
        e.steps ? JSON.stringify(e.steps) : null,
        e.servings ?? null,
        now,
        e.servings === undefined ? 1 : 0,
      ),
  );

  for (const { date, slot } of clear) {
    statements.push(
      slot
        ? db
            .prepare("DELETE FROM meal_entries WHERE household_id = ? AND date = ? AND slot = ?")
            .bind(householdId, date, slot)
        : db.prepare("DELETE FROM meal_entries WHERE household_id = ? AND date = ?").bind(householdId, date),
    );
  }

  if (statements.length > 0) await db.batch(statements);

  const written = new Set(entries.map((e) => `${e.date} ${e.slot}`));
  const onDates = await getMealEntriesByDates(db, householdId, [...new Set(entries.map((e) => e.date))]);
  return onDates.filter((m) => written.has(`${m.date} ${m.slot}`));
}

/**
 * Moves a meal, with the feedback on it, swapping with whatever is at the destination.
 * Returns false when there is no meal to move.
 */
export async function moveMealEntry(
  db: D1Database,
  householdId: string,
  from: MealKey,
  to: MealKey,
): Promise<boolean> {
  const source = await getMealEntry(db, householdId, from);
  if (!source) return false;
  if (from.date === to.date && from.slot === to.slot) return true;
  const target = await getMealEntry(db, householdId, to);

  const parked = { date: "moving", slot: from.slot };
  const relocate = (meal: MealEntry, a: MealKey, b: MealKey): D1PreparedStatement[] => [
    db
      .prepare("UPDATE meal_entries SET date = ?, slot = ? WHERE household_id = ? AND date = ? AND slot = ?")
      .bind(b.date, b.slot, householdId, a.date, a.slot),
    // Only the feedback on this meal moves; older meals' feedback stays with its date.
    db
      .prepare(
        "UPDATE OR REPLACE meal_feedback SET date = ?, slot = ? WHERE household_id = ? AND date = ? AND slot = ? AND meal_snapshot = ?",
      )
      .bind(b.date, b.slot, householdId, a.date, a.slot, mealSnapshot(meal)),
  ];

  await db.batch([
    ...relocate(source, from, parked),
    ...(target ? relocate(target, to, from) : []),
    ...relocate(source, parked, to),
  ]);
  return true;
}

export async function deleteMealEntries(
  db: D1Database,
  householdId: string,
  dates: string[],
  slot?: MealSlot,
): Promise<number> {
  if (dates.length === 0) return 0;
  const placeholders = dates.map(() => "?").join(", ");
  const result = await db
    .prepare(
      `DELETE FROM meal_entries WHERE household_id = ? AND date IN (${placeholders})${slot ? " AND slot = ?" : ""}`,
    )
    .bind(householdId, ...dates, ...(slot ? [slot] : []))
    .run();
  return result.meta.changes;
}

// ── Preferences ──────────────────────────────────────────────────────────

export async function listPreferences(
  db: D1Database,
  householdId: string,
  key?: string,
): Promise<Preference[]> {
  let query = "SELECT * FROM preferences WHERE household_id = ?";
  const bindings: unknown[] = [householdId];
  if (key !== undefined) {
    query += " AND key = ?";
    bindings.push(key);
  }
  query += " ORDER BY key";
  const result = await db.prepare(query).bind(...bindings).all<Preference>();
  return result.results;
}

export async function getPreferenceHistory(
  db: D1Database,
  householdId: string,
  key?: string,
): Promise<PreferenceHistory[]> {
  let query = "SELECT * FROM preference_history WHERE household_id = ?";
  const bindings: unknown[] = [householdId];
  if (key !== undefined) {
    query += " AND preference_key = ?";
    bindings.push(key);
  }
  query += " ORDER BY changed_at DESC";
  const result = await db.prepare(query).bind(...bindings).all<PreferenceHistory>();
  return result.results;
}

export async function setPreference(
  db: D1Database,
  householdId: string,
  key: string,
  value: string,
  notes?: string | null,
): Promise<Preference> {
  const now = Date.now();
  const existing = await db
    .prepare("SELECT * FROM preferences WHERE household_id = ? AND key = ?")
    .bind(householdId, key)
    .first<Preference>();

  const histId = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO preference_history (id, household_id, preference_key, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(histId, householdId, key, existing?.value ?? null, value, now)
    .run();

  if (existing) {
    await db
      .prepare("UPDATE preferences SET value = ?, notes = ?, updated_at = ? WHERE id = ?")
      .bind(value, notes !== undefined ? notes : existing.notes, now, existing.id)
      .run();
    const updated = await db
      .prepare("SELECT * FROM preferences WHERE id = ?")
      .bind(existing.id)
      .first<Preference>();
    return updated!;
  }

  const id = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO preferences (id, household_id, key, value, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id, householdId, key, value, notes ?? null, now)
    .run();

  return { id, household_id: householdId, key, value, notes: notes ?? null, updated_at: now };
}

export async function deletePreference(
  db: D1Database,
  householdId: string,
  key: string,
): Promise<boolean> {
  const existing = await db
    .prepare("SELECT * FROM preferences WHERE household_id = ? AND key = ?")
    .bind(householdId, key)
    .first<Preference>();

  if (!existing) return false;

  const now = Date.now();
  const histId = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        "INSERT INTO preference_history (id, household_id, preference_key, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(histId, householdId, key, existing.value, null, now),
    db
      .prepare("DELETE FROM preferences WHERE household_id = ? AND key = ?")
      .bind(householdId, key),
  ]);
  return true;
}

// ── Meal feedback ────────────────────────────────────────────────────────

/** Identifies the version of a meal that feedback was given on. */
export function mealSnapshot(meal: { name: string; ingredients: string | null; steps: string | null }): string {
  return JSON.stringify({ name: meal.name, ingredients: meal.ingredients, steps: meal.steps });
}

export async function getMealFeedback(
  db: D1Database,
  householdId: string,
  key: MealKey,
): Promise<MealFeedback | null> {
  const meal = await getMealEntry(db, householdId, key);
  if (!meal) return null;
  return db
    .prepare("SELECT * FROM meal_feedback WHERE household_id = ? AND date = ? AND slot = ? AND meal_snapshot = ?")
    .bind(householdId, key.date, key.slot, mealSnapshot(meal))
    .first<MealFeedback>();
}

export async function getMealFeedbackByDates(
  db: D1Database,
  householdId: string,
  dates: string[],
): Promise<MealFeedback[]> {
  if (dates.length === 0) return [];
  const result = await db
    .prepare(
      `SELECT * FROM meal_feedback WHERE household_id = ? AND date IN (${dates.map(() => "?").join(", ")}) ORDER BY updated_at DESC`,
    )
    .bind(householdId, ...dates)
    .all<MealFeedback>();
  return result.results;
}

export async function upsertMealFeedback(
  db: D1Database,
  householdId: string,
  key: MealKey,
  feedback: { rating?: number; notes?: string; tags?: string[] },
): Promise<MealFeedback> {
  const { date, slot } = key;
  const now = Date.now();
  const tagsJson = feedback.tags !== undefined ? JSON.stringify(feedback.tags) : undefined;

  // Snapshot the current meal entry to use as the match key
  const mealEntry = await getMealEntry(db, householdId, key);
  const currentSnapshot = mealEntry ? mealSnapshot(mealEntry) : null;

  // Find existing feedback whose snapshot matches the current meal (same meal = edit, different = new record)
  const existing = currentSnapshot !== null
    ? await db
        .prepare("SELECT * FROM meal_feedback WHERE household_id = ? AND date = ? AND slot = ? AND meal_snapshot = ?")
        .bind(householdId, date, slot, currentSnapshot)
        .first<MealFeedback>()
    : await db
        .prepare("SELECT * FROM meal_feedback WHERE household_id = ? AND date = ? AND slot = ? AND meal_snapshot IS NULL")
        .bind(householdId, date, slot)
        .first<MealFeedback>();

  if (existing) {
    // Same meal — update the existing feedback row; snapshot is never overwritten
    await db
      .prepare(
        "UPDATE meal_feedback SET rating = ?, notes = ?, tags = ?, updated_at = ? WHERE id = ?",
      )
      .bind(
        feedback.rating !== undefined ? feedback.rating : existing.rating,
        feedback.notes !== undefined ? feedback.notes : existing.notes,
        tagsJson !== undefined ? tagsJson : existing.tags,
        now,
        existing.id,
      )
      .run();
    const updated = await db
      .prepare("SELECT * FROM meal_feedback WHERE id = ?")
      .bind(existing.id)
      .first<MealFeedback>();
    return updated!;
  }

  // Meal has changed (or no existing feedback) — create a new record
  const id = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO meal_feedback (id, household_id, date, slot, rating, notes, tags, meal_snapshot, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, householdId, date, slot, feedback.rating ?? null, feedback.notes ?? null, tagsJson ?? null, currentSnapshot, now, now)
    .run();

  return {
    id,
    household_id: householdId,
    date,
    slot,
    rating: feedback.rating ?? null,
    notes: feedback.notes ?? null,
    tags: tagsJson ?? null,
    meal_snapshot: currentSnapshot,
    created_at: now,
    updated_at: now,
  };
}

export interface MealSearchRow {
  date: string;
  slot: MealSlot;
  name: string;
  ingredients: string | null;
  steps: string | null;
  rating: number | null;
  notes: string | null;       // feedback notes (consistent with meal_feedback_set response)
  tags: string | null;
  meal_snapshot: string | null;
}

export async function searchMeals(
  db: D1Database,
  householdId: string,
  opts: { query?: string; minRating?: number; maxRating?: number; tag?: string },
): Promise<MealSearchRow[]> {
  // Two-query approach to avoid correlated subqueries:
  // 1. Fetch all meal entries for the household (recent first)
  // 2. Fetch all their feedback in a single IN query
  // 3. Match and filter in application code so feedback notes are also searchable

  // Limit the initial fetch to avoid hitting SQLite's bind-parameter cap (999)
  // when building the follow-up IN clause. 500 covers ~1.5 years of daily meals.
  const mealRows = (
    await db
      .prepare("SELECT * FROM meal_entries WHERE household_id = ? ORDER BY date DESC LIMIT 500")
      .bind(householdId)
      .all<MealEntry>()
  ).results;

  if (mealRows.length === 0) return [];

  const feedbackRows = await getMealFeedbackByDates(db, householdId, [...new Set(mealRows.map((m) => m.date))]);

  const queryLower = opts.query?.toLowerCase();
  const results: MealSearchRow[] = [];

  for (const meal of mealRows) {
    // Only match feedback whose snapshot equals the current meal exactly.
    // No fallback: stale feedback from a prior meal version is not shown.
    const snapshot = mealSnapshot(meal);
    const fb = feedbackRows.find(
      (f) => f.date === meal.date && f.slot === meal.slot && f.meal_snapshot === snapshot,
    ) ?? null;

    // Text search covers meal name, ingredients JSON, and matching feedback notes
    if (queryLower) {
      const nameMatch = meal.name.toLowerCase().includes(queryLower);
      const ingMatch = meal.ingredients?.toLowerCase().includes(queryLower) ?? false;
      const notesMatch = fb?.notes?.toLowerCase().includes(queryLower) ?? false;
      if (!nameMatch && !ingMatch && !notesMatch) continue;
    }

    // Rating and tag filters require matching feedback with a value
    if (opts.minRating !== undefined && (fb?.rating ?? null) === null) continue;
    if (opts.minRating !== undefined && fb!.rating! < opts.minRating) continue;
    if (opts.maxRating !== undefined && (fb?.rating ?? null) === null) continue;
    if (opts.maxRating !== undefined && fb!.rating! > opts.maxRating) continue;

    if (opts.tag) {
      if (!fb?.tags) continue;
      try {
        if (!(JSON.parse(fb.tags) as string[]).includes(opts.tag)) continue;
      } catch {
        continue;
      }
    }

    results.push({
      date: meal.date,
      slot: meal.slot,
      name: meal.name,
      ingredients: meal.ingredients,
      steps: meal.steps,
      rating: fb?.rating ?? null,
      notes: fb?.notes ?? null,
      tags: fb?.tags ?? null,
      meal_snapshot: fb?.meal_snapshot ?? null,
    });

    if (results.length >= 50) break;
  }

  return results;
}

// ── Ingredient macros ────────────────────────────────────────────────────

export async function listIngredientMacros(
  db: D1Database,
  householdId: string,
): Promise<IngredientMacros[]> {
  const result = await db
    .prepare("SELECT * FROM ingredient_macros WHERE household_id = ? ORDER BY name")
    .bind(householdId)
    .all<IngredientMacros>();
  return result.results;
}

export async function getIngredientMacrosByName(
  db: D1Database,
  householdId: string,
  name: string,
): Promise<IngredientMacros | null> {
  const names = await loadIngredientNames(db, householdId);
  const keys = names.keys(name);
  const rows = await db
    .prepare(
      `SELECT * FROM ingredient_macros WHERE household_id = ? AND lower(name) IN (${keys.map(() => "?").join(", ")})`,
    )
    .bind(householdId, ...keys)
    .all<IngredientMacros>();
  return names.pick(name, rows.results, (r) => r.name) ?? null;
}

export async function upsertIngredientMacros(
  db: D1Database,
  householdId: string,
  macros: {
    name: string;
    servingSize?: number;
    servingUnit?: string;
    calories: number;
    proteinG?: number | null;
    carbsG?: number | null;
    fatG?: number | null;
    fiberG?: number | null;
    saturatedFatG?: number | null;
    sodiumMg?: number | null;
    unitSize?: number | null;
    unitSizeUnit?: "g" | "ml";
    portionSize?: number | null;
    portionUnit?: string;
    // Omit for manual entry, which clears import provenance if it changes the nutrition.
    source?: { source: string; ref: string; label: string };
  },
): Promise<IngredientMacros> {
  const now = Date.now();
  const existing = await getIngredientMacrosByName(db, householdId, macros.name);
  const servingSize = macros.servingSize ?? existing?.serving_size ?? 100;
  const servingUnit = macros.servingUnit ?? existing?.serving_unit ?? "g";
  const proteinG = macros.proteinG !== undefined ? macros.proteinG : existing?.protein_g ?? null;
  const carbsG = macros.carbsG !== undefined ? macros.carbsG : existing?.carbs_g ?? null;
  const fatG = macros.fatG !== undefined ? macros.fatG : existing?.fat_g ?? null;
  const fiberG = macros.fiberG !== undefined ? macros.fiberG : existing?.fiber_g ?? null;
  const saturatedFatG = macros.saturatedFatG !== undefined ? macros.saturatedFatG : existing?.saturated_fat_g ?? null;
  const sodiumMg = macros.sodiumMg !== undefined ? macros.sodiumMg : existing?.sodium_mg ?? null;

  const unitSize = macros.unitSize !== undefined ? macros.unitSize : existing?.unit_size ?? null;
  const unitSizeUnit = unitSize === null ? null : macros.unitSizeUnit ?? existing?.unit_size_unit ?? "g";

  const portionSize = macros.portionSize !== undefined ? macros.portionSize : existing?.portion_size ?? null;
  const portionUnit = portionSize === null ? null : macros.portionUnit ?? existing?.portion_unit ?? servingUnit;

  // Editing only a serving or piece size leaves the values as imported.
  const sameNutrition =
    existing !== null &&
    existing.serving_size === servingSize &&
    existing.serving_unit === servingUnit &&
    existing.calories === macros.calories &&
    existing.protein_g === proteinG &&
    existing.carbs_g === carbsG &&
    existing.fat_g === fatG &&
    existing.fiber_g === fiberG &&
    existing.saturated_fat_g === saturatedFatG &&
    existing.sodium_mg === sodiumMg;
  const source = macros.source?.source ?? (sameNutrition ? existing.source : null);
  const sourceRef = macros.source?.ref ?? (sameNutrition ? existing.source_ref : null);
  const sourceLabel = macros.source?.label ?? (sameNutrition ? existing.source_label : null);

  if (existing) {
    await db
      .prepare(
        "UPDATE ingredient_macros SET serving_size = ?, serving_unit = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, fiber_g = ?, saturated_fat_g = ?, sodium_mg = ?, updated_at = ?, source = ?, source_ref = ?, source_label = ?, unit_size = ?, unit_size_unit = ?, portion_size = ?, portion_unit = ? WHERE id = ?",
      )
      .bind(servingSize, servingUnit, macros.calories, proteinG, carbsG, fatG, fiberG, saturatedFatG, sodiumMg, now, source, sourceRef, sourceLabel, unitSize, unitSizeUnit, portionSize, portionUnit, existing.id)
      .run();
    return {
      ...existing,
      serving_size: servingSize,
      serving_unit: servingUnit,
      calories: macros.calories,
      protein_g: proteinG,
      carbs_g: carbsG,
      fat_g: fatG,
      fiber_g: fiberG,
      saturated_fat_g: saturatedFatG,
      sodium_mg: sodiumMg,
      updated_at: now,
      source,
      source_ref: sourceRef,
      source_label: sourceLabel,
      unit_size: unitSize,
      unit_size_unit: unitSizeUnit,
      portion_size: portionSize,
      portion_unit: portionUnit,
    };
  }

  const storedName = (await loadIngredientNames(db, householdId)).display(macros.name);
  const id = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO ingredient_macros (id, household_id, name, serving_size, serving_unit, calories, protein_g, carbs_g, fat_g, fiber_g, saturated_fat_g, sodium_mg, updated_at, source, source_ref, source_label, unit_size, unit_size_unit, portion_size, portion_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, householdId, storedName, servingSize, servingUnit, macros.calories, proteinG, carbsG, fatG, fiberG, saturatedFatG, sodiumMg, now, source, sourceRef, sourceLabel, unitSize, unitSizeUnit, portionSize, portionUnit)
    .run();

  return {
    id,
    household_id: householdId,
    name: storedName,
    serving_size: servingSize,
    serving_unit: servingUnit,
    calories: macros.calories,
    protein_g: proteinG,
    carbs_g: carbsG,
    fat_g: fatG,
    fiber_g: fiberG,
    saturated_fat_g: saturatedFatG,
    sodium_mg: sodiumMg,
    updated_at: now,
    source,
    source_ref: sourceRef,
    source_label: sourceLabel,
    unit_size: unitSize,
    unit_size_unit: unitSizeUnit,
    portion_size: portionSize,
    portion_unit: portionUnit,
  };
}

export async function deleteIngredientMacros(
  db: D1Database,
  householdId: string,
  name: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM ingredient_macros WHERE household_id = ? AND lower(name) = lower(?)")
    .bind(householdId, name)
    .run();
  return result.meta.changes > 0;
}

// ── Food log ─────────────────────────────────────────────────────────────

export async function addFoodLogEntries(
  db: D1Database,
  householdId: string,
  entries: Array<{
    date: string;
    mealCategory: string;
    name: string;
    quantity?: number | null;
    unit?: string | null;
    calories: number;
    proteinG?: number | null;
    carbsG?: number | null;
    fatG?: number | null;
    fiberG?: number | null;
    saturatedFatG?: number | null;
    sodiumMg?: number | null;
    missingIngredients?: string[];
    partialFields?: string[];
  }>,
): Promise<FoodLogEntry[]> {
  const now = Date.now();
  const rows: FoodLogEntry[] = entries.map((e) => ({
    id: crypto.randomUUID(),
    household_id: householdId,
    date: e.date,
    meal_category: e.mealCategory,
    name: e.name,
    quantity: e.quantity ?? null,
    unit: e.unit ?? null,
    calories: e.calories,
    protein_g: e.proteinG ?? null,
    carbs_g: e.carbsG ?? null,
    fat_g: e.fatG ?? null,
    fiber_g: e.fiberG ?? null,
    saturated_fat_g: e.saturatedFatG ?? null,
    sodium_mg: e.sodiumMg ?? null,
    missing_ingredients: e.missingIngredients?.length ? JSON.stringify(e.missingIngredients) : null,
    partial_fields: e.partialFields?.length ? JSON.stringify(e.partialFields) : null,
    created_at: now,
  }));

  const statements = rows.map((r) =>
    db
      .prepare(
        "INSERT INTO food_log_entries (id, household_id, date, meal_category, name, quantity, unit, calories, protein_g, carbs_g, fat_g, fiber_g, saturated_fat_g, sodium_mg, created_at, missing_ingredients, partial_fields) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(r.id, r.household_id, r.date, r.meal_category, r.name, r.quantity, r.unit, r.calories, r.protein_g, r.carbs_g, r.fat_g, r.fiber_g, r.saturated_fat_g, r.sodium_mg, r.created_at, r.missing_ingredients, r.partial_fields),
  );
  if (statements.length > 0) await db.batch(statements);

  return rows;
}

export async function getFoodLogEntries(
  db: D1Database,
  householdId: string,
  dateFrom: string,
  dateTo: string,
): Promise<FoodLogEntry[]> {
  const result = await db
    .prepare(
      "SELECT * FROM food_log_entries WHERE household_id = ? AND date >= ? AND date <= ? ORDER BY date, created_at",
    )
    .bind(householdId, dateFrom, dateTo)
    .all<FoodLogEntry>();
  return result.results;
}

export async function deleteFoodLogEntries(
  db: D1Database,
  householdId: string,
  opts: { ids?: string[]; dates?: string[] },
): Promise<number> {
  let changes = 0;
  if (opts.ids && opts.ids.length > 0) {
    const placeholders = opts.ids.map(() => "?").join(", ");
    const result = await db
      .prepare(`DELETE FROM food_log_entries WHERE household_id = ? AND id IN (${placeholders})`)
      .bind(householdId, ...opts.ids)
      .run();
    changes += result.meta.changes;
  }
  if (opts.dates && opts.dates.length > 0) {
    const placeholders = opts.dates.map(() => "?").join(", ");
    const result = await db
      .prepare(`DELETE FROM food_log_entries WHERE household_id = ? AND date IN (${placeholders})`)
      .bind(householdId, ...opts.dates)
      .run();
    changes += result.meta.changes;
  }
  return changes;
}

// ── Ingredient → supermarket product links ───────────────────────────────

export interface IngredientProduct {
  household_id: string;
  name: string;
  provider: string;
  product_id: string;
  label: string;
  updated_at: number;
}

export async function listIngredientProducts(
  db: D1Database,
  householdId: string,
  provider: string,
): Promise<IngredientProduct[]> {
  const result = await db
    .prepare("SELECT * FROM ingredient_products WHERE household_id = ? AND provider = ? ORDER BY name")
    .bind(householdId, provider)
    .all<IngredientProduct>();
  return result.results;
}

export async function setIngredientProduct(
  db: D1Database,
  householdId: string,
  link: { name: string; provider: string; productId: string; label: string },
): Promise<void> {
  const names = await loadIngredientNames(db, householdId);
  const remove = db.prepare(
    "DELETE FROM ingredient_products WHERE household_id = ? AND provider = ? AND lower(name) = ?",
  );
  await db.batch([
    ...names.keys(link.name).map((key) => remove.bind(householdId, link.provider, key)),
    db
      .prepare(
        "INSERT INTO ingredient_products (household_id, name, provider, product_id, label, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(householdId, names.display(link.name), link.provider, link.productId, link.label, Date.now()),
  ]);
}

export async function deleteIngredientProduct(
  db: D1Database,
  householdId: string,
  provider: string,
  name: string,
): Promise<boolean> {
  const names = await loadIngredientNames(db, householdId);
  const remove = db.prepare(
    "DELETE FROM ingredient_products WHERE household_id = ? AND provider = ? AND lower(name) = ?",
  );
  const results = await db.batch(names.keys(name).map((key) => remove.bind(householdId, provider, key)));
  return results.some((r) => r.meta.changes > 0);
}

// ── Ingredient names ─────────────────────────────────────────────────────

export async function loadIngredientNames(db: D1Database, householdId: string): Promise<IngredientNames> {
  const result = await db
    .prepare("SELECT alias, name FROM ingredient_aliases WHERE household_id = ? ORDER BY created_at, alias")
    .bind(householdId)
    .all<{ alias: string; name: string }>();
  return new IngredientNames(result.results);
}

// Folds every name of `main` and of each alias into one ingredient shown as `main`.
export async function mergeIngredientNames(
  db: D1Database,
  householdId: string,
  main: string,
  aliases: string[],
): Promise<void> {
  const names = await loadIngredientNames(db, householdId);
  const keys = new Set([main, ...aliases].flatMap((n) => [nameKey(n), ...names.keys(n)]));
  const now = Date.now();
  const remove = db.prepare("DELETE FROM ingredient_aliases WHERE household_id = ? AND lower(alias) = ?");
  const insert = db.prepare(
    "INSERT INTO ingredient_aliases (household_id, alias, name, created_at) VALUES (?, ?, ?, ?)",
  );
  await db.batch([
    ...[...keys].map((key) => remove.bind(householdId, key)),
    ...[...keys].filter((key) => key !== nameKey(main)).map((key) => insert.bind(householdId, key, main.trim(), now)),
  ]);
}

export async function removeIngredientAliases(
  db: D1Database,
  householdId: string,
  aliases: string[],
): Promise<number> {
  const remove = db.prepare("DELETE FROM ingredient_aliases WHERE household_id = ? AND lower(alias) = ?");
  const results = await db.batch(aliases.map((a) => remove.bind(householdId, nameKey(a))));
  return results.reduce((sum, r) => sum + r.meta.changes, 0);
}

// ── Supermarket price cache ──────────────────────────────────────────────

export async function getCachedProducts(
  db: D1Database,
  provider: string,
  storeId: string,
  productIds: string[],
): Promise<{ product_id: string; data: string; fetched_at: number }[]> {
  const rows: { product_id: string; data: string; fetched_at: number }[] = [];
  // D1 caps the parameters in one query at 100.
  for (let i = 0; i < productIds.length; i += 90) {
    const ids = productIds.slice(i, i + 90);
    const result = await db
      .prepare(
        `SELECT product_id, data, fetched_at FROM product_cache WHERE provider = ? AND store_id = ? AND product_id IN (${ids.map(() => "?").join(", ")})`,
      )
      .bind(provider, storeId, ...ids)
      .all<{ product_id: string; data: string; fetched_at: number }>();
    rows.push(...result.results);
  }
  return rows;
}

export async function saveCachedProduct(
  db: D1Database,
  provider: string,
  storeId: string,
  productId: string,
  data: string,
  fetchedAt: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO product_cache (provider, store_id, product_id, data, fetched_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(provider, store_id, product_id) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`,
    )
    .bind(provider, storeId, productId, data, fetchedAt)
    .run();
}
