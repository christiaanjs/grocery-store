import type { ActivityEntry, ActivitySettings } from "../../types/shared.ts";
import { DEFAULT_ACTIVITY_SETTINGS } from "../../types/shared.ts";

interface ActivityRow {
  id: string;
  date: string;
  source: ActivityEntry["source"];
  name: string;
  calories: number;
}

// Imports fetched at or before `expiredBefore` are treated as gone.
export async function listActivities(
  db: D1Database,
  userId: string,
  from: string,
  to: string,
  expiredBefore: number,
): Promise<ActivityEntry[]> {
  const result = await db
    .prepare(
      `SELECT id, date, source, name, calories FROM activity_entries
       WHERE user_id = ? AND date BETWEEN ? AND ? AND (source != 'strava' OR created_at > ?)
       ORDER BY date, created_at, id`,
    )
    .bind(userId, from, to, expiredBefore)
    .all<ActivityRow>();
  return result.results;
}

export async function addActivity(
  db: D1Database,
  userId: string,
  entry: { date: string; name: string; calories: number },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO activity_entries (id, user_id, date, source, name, calories, created_at) VALUES (?, ?, ?, 'manual', ?, ?, ?)",
    )
    .bind(crypto.randomUUID(), userId, entry.date, entry.name, entry.calories, Date.now())
    .run();
}

export async function deleteActivities(db: D1Database, userId: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const results = await db.batch(
    ids.map((id) => db.prepare("DELETE FROM activity_entries WHERE user_id = ? AND id = ?").bind(userId, id)),
  );
  return results.reduce((n, r) => n + r.meta.changes, 0);
}

// Swaps a day's imported activities for a fresh set in one transaction.
export async function replaceStravaDay(
  db: D1Database,
  userId: string,
  date: string,
  activities: { ref: string; name: string; calories: number }[],
): Promise<void> {
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM activity_entries WHERE user_id = ? AND source = 'strava' AND date = ?").bind(userId, date),
    // OR REPLACE: an activity whose date was edited on Strava moves here.
    ...activities.map((a) =>
      db
        .prepare(
          `INSERT OR REPLACE INTO activity_entries (id, user_id, date, source, source_ref, name, calories, created_at)
           VALUES (?, ?, ?, 'strava', ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, date, a.ref, a.name, a.calories, now),
    ),
  ]);
}

export async function purgeStravaActivities(db: D1Database, expiredBefore: number): Promise<void> {
  await db.prepare("DELETE FROM activity_entries WHERE source = 'strava' AND created_at <= ?").bind(expiredBefore).run();
}

export async function getActivitySettings(db: D1Database, userId: string): Promise<ActivitySettings> {
  const row = await db
    .prepare("SELECT calorie_share, use_base_target FROM activity_settings WHERE user_id = ?")
    .bind(userId)
    .first<{ calorie_share: number; use_base_target: number }>();
  if (!row) return { ...DEFAULT_ACTIVITY_SETTINGS };
  return { calorie_share: row.calorie_share, use_base_target: row.use_base_target === 1 };
}

export async function saveActivitySettings(db: D1Database, userId: string, settings: ActivitySettings): Promise<void> {
  await db
    .prepare(
      `INSERT INTO activity_settings (user_id, calorie_share, use_base_target, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         calorie_share = excluded.calorie_share,
         use_base_target = excluded.use_base_target,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, settings.calorie_share, settings.use_base_target ? 1 : 0, Date.now())
    .run();
}

export interface StravaConnectionRow {
  user_id: string;
  athlete_name: string | null;
  encrypted_tokens: string;
  token_iv: string;
  expires_at: number;
  updated_at: number;
}

export async function getStravaConnection(db: D1Database, userId: string): Promise<StravaConnectionRow | null> {
  return db.prepare("SELECT * FROM strava_connections WHERE user_id = ?").bind(userId).first<StravaConnectionRow>();
}

export async function saveStravaConnection(
  db: D1Database,
  userId: string,
  connection: { athleteName: string | null; encryptedTokens: string; tokenIv: string; expiresAt: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO strava_connections (user_id, athlete_name, encrypted_tokens, token_iv, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         athlete_name = COALESCE(excluded.athlete_name, athlete_name),
         encrypted_tokens = excluded.encrypted_tokens,
         token_iv = excluded.token_iv,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, connection.athleteName, connection.encryptedTokens, connection.tokenIv, connection.expiresAt, Date.now())
    .run();
}

// Forgets the tokens, and the imported activities too when asked.
export async function deleteStravaConnection(db: D1Database, userId: string, withActivities: boolean): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM strava_connections WHERE user_id = ?").bind(userId),
    ...(withActivities
      ? [db.prepare("DELETE FROM activity_entries WHERE user_id = ? AND source = 'strava'").bind(userId)]
      : []),
  ]);
}
