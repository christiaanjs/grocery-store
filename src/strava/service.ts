// A user's Strava connection: stored tokens and importing a day of activities.
import type { Env } from "../types.ts";
import { decryptToken, encryptToken } from "../crypto.ts";
import {
  deleteStravaConnection,
  getStravaConnection,
  replaceStravaDay,
  saveStravaConnection,
} from "../db/activity.ts";
import {
  StravaError,
  getStravaActivity,
  listStravaActivities,
  refreshTokens,
  revoke,
  type StravaApp,
  type StravaTokens,
} from "./client.ts";

export function stravaApp(env: Env): StravaApp | null {
  if (!env.STRAVA_CLIENT_ID || !env.STRAVA_CLIENT_SECRET || !env.INTEGRATION_SECRET) return null;
  return { clientId: env.STRAVA_CLIENT_ID, clientSecret: env.STRAVA_CLIENT_SECRET };
}

export async function storeTokens(env: Env, userId: string, tokens: StravaTokens): Promise<void> {
  const { ciphertext, iv } = await encryptToken(
    env.INTEGRATION_SECRET,
    JSON.stringify({ access_token: tokens.access_token, refresh_token: tokens.refresh_token }),
  );
  const athleteName = [tokens.athlete?.firstname, tokens.athlete?.lastname].filter(Boolean).join(" ");
  await saveStravaConnection(env.DB, userId, {
    athleteName: athleteName || null,
    encryptedTokens: ciphertext,
    tokenIv: iv,
    expiresAt: tokens.expires_at,
  });
}

async function storedTokens(env: Env, userId: string) {
  const row = await getStravaConnection(env.DB, userId);
  if (!row) return null;
  const plain = await decryptToken(env.INTEGRATION_SECRET, row.encrypted_tokens, row.token_iv);
  return { ...(JSON.parse(plain) as { access_token: string; refresh_token: string }), expires_at: row.expires_at };
}

const reconnect = () => new StravaError("Strava is not connected. Connect it under Integrations.", 409);

async function accessToken(env: Env, app: StravaApp, userId: string): Promise<string> {
  const tokens = await storedTokens(env, userId);
  if (!tokens) throw reconnect();
  if (tokens.expires_at > Date.now() / 1000 + 60) return tokens.access_token;
  try {
    const fresh = await refreshTokens(app, tokens.refresh_token);
    // Strava invalidates the old refresh token, so save before doing anything else.
    await storeTokens(env, userId, fresh);
    return fresh.access_token;
  } catch (err) {
    if (err instanceof StravaError && (err.status === 400 || err.status === 401)) {
      await deleteStravaConnection(env.DB, userId, false);
      throw reconnect();
    }
    throw err;
  }
}

export async function disconnect(env: Env, userId: string): Promise<void> {
  const app = stravaApp(env);
  if (app) {
    try {
      const tokens = await storedTokens(env, userId);
      if (tokens) await revoke(app, tokens.refresh_token);
    } catch (err) {
      console.error("[strava] revoke failed", err); // forget our copy regardless
    }
  }
  await deleteStravaConnection(env.DB, userId, true);
}

// Fetches everything before replacing, so a failure leaves the earlier import in place.
export async function importDay(env: Env, app: StravaApp, userId: string, date: string) {
  const token = await accessToken(env, app, userId);
  // A day either side covers every time zone; start_date_local picks the day.
  const midnight = Date.parse(`${date}T00:00:00Z`) / 1000;
  const nearby = await listStravaActivities(token, midnight - 86_400, midnight + 2 * 86_400);
  const activities: { ref: string; name: string; calories: number }[] = [];
  const without_calories: string[] = [];
  for (const summary of nearby.filter((a) => a.start_date_local.slice(0, 10) === date)) {
    const { calories } = await getStravaActivity(token, summary.id);
    if (calories !== undefined && calories > 0) {
      activities.push({ ref: String(summary.id), name: summary.name, calories: Math.round(calories) });
    } else {
      without_calories.push(summary.name);
    }
  }
  await replaceStravaDay(env.DB, userId, date, activities);
  return { imported: activities.length, without_calories };
}
