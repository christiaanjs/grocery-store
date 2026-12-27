// The parts of the Strava API this app uses: https://developers.strava.com/docs/reference/
const BASE = "https://www.strava.com";

export class StravaError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "StravaError";
  }
}

export interface StravaApp {
  clientId: string;
  clientSecret: string;
}

export interface StravaTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete?: { firstname?: string; lastname?: string };
}

export function authorizeUrl(app: StravaApp, redirectUri: string, state: string): string {
  const url = new URL(`${BASE}/oauth/authorize`);
  url.searchParams.set("client_id", app.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("approval_prompt", "auto");
  // read_all includes activities marked "Only You".
  url.searchParams.set("scope", "activity:read_all");
  url.searchParams.set("state", state);
  return url.toString();
}

async function read(res: Response): Promise<unknown> {
  if (res.ok) return res.json();
  if (res.status === 429) throw new StravaError("Strava's rate limit is used up. Try again in 15 minutes.", 429);
  throw new StravaError(`Strava request failed (${res.status})`, res.status);
}

async function token(app: StravaApp, grant: Record<string, string>): Promise<StravaTokens> {
  const res = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...grant }),
  });
  return (await read(res)) as StravaTokens;
}

export const exchangeCode = (app: StravaApp, code: string) =>
  token(app, { grant_type: "authorization_code", code });

export const refreshTokens = (app: StravaApp, refreshToken: string) =>
  token(app, { grant_type: "refresh_token", refresh_token: refreshToken });

export async function revoke(app: StravaApp, refreshToken: string): Promise<void> {
  const res = await fetch(`${BASE}/oauth/revoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa(`${app.clientId}:${app.clientSecret}`)}`,
    },
    body: new URLSearchParams({ token: refreshToken }),
  });
  if (!res.ok) throw new StravaError(`Strava revoke failed (${res.status})`, res.status);
}

async function get<T>(accessToken: string, path: string): Promise<T> {
  const res = await fetch(`${BASE}/api/v3${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  return (await read(res)) as T;
}

export interface StravaActivity {
  id: number;
  name: string;
  start_date_local: string;
  // Only on the single-activity response.
  calories?: number;
}

export const listStravaActivities = (accessToken: string, after: number, before: number) =>
  get<StravaActivity[]>(accessToken, `/athlete/activities?after=${after}&before=${before}&per_page=100`);

export const getStravaActivity = (accessToken: string, id: number) =>
  get<StravaActivity>(accessToken, `/activities/${id}`);
