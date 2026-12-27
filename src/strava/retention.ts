// How long imported Strava data is kept, set per deployment.
const DEFAULT_DAYS = 7; // the most Strava's API policy allows
const DAY_MS = 86_400_000;

// null keeps it for good ("0"). Anything unreadable falls back to the default.
export function retentionDays(configured: string | undefined): number | null {
  const days = configured === undefined || configured.trim() === "" ? DEFAULT_DAYS : Number(configured);
  if (!Number.isFinite(days) || days < 0) return DEFAULT_DAYS;
  return days === 0 ? null : days;
}

// Imports fetched at or before this time have expired.
export function expiredBefore(configured: string | undefined, now = Date.now()): number {
  const days = retentionDays(configured);
  return days === null ? 0 : now - days * DAY_MS;
}
