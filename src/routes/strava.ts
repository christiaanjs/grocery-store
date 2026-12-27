import { Hono } from "hono/tiny";
import { createMiddleware } from "hono/factory";
import type { Env } from "../types.ts";
import { authenticate } from "../auth/middleware.ts";
import { getOrCreateHousehold } from "../db/queries.ts";
import { getAndDeleteIntegrationAuthState, insertIntegrationAuthState } from "../db/integrations.ts";
import { getStravaConnection } from "../db/activity.ts";
import { StravaError, authorizeUrl, exchangeCode } from "../strava/client.ts";
import { retentionDays } from "../strava/retention.ts";
import { disconnect, importDay, storeTokens, stravaApp } from "../strava/service.ts";
import { isIsoDate } from "../../types/dates.ts";

const STATE_PREFIX = "strava_";

type Context = { Bindings: Env; Variables: { userId: string } };

const requireUser = createMiddleware<Context>(async (c, next) => {
  const auth = await authenticate(c.req.raw, c.env);
  if (!auth) return new Response("Unauthorized", { status: 401 });
  await getOrCreateHousehold(c.env.DB, auth.userId); // the tables reference users
  c.set("userId", auth.userId);
  return next();
});

const fail = (error: string, status: number) => Response.json({ error }, { status });

function stravaFailure(err: unknown): Response {
  console.error("[strava]", err);
  if (!(err instanceof StravaError)) return fail("Strava request failed", 502);
  // Never pass Strava's 401 on: the web app would take it as its own session expiring.
  return fail(err.message, err.status === 409 || err.status === 429 ? err.status : 502);
}

const body = async (request: Request) =>
  (await request.json().catch(() => ({}))) as Record<string, unknown>;

export const stravaRouter = new Hono<Context>();

stravaRouter.get("/", requireUser, async (c) => {
  const connection = await getStravaConnection(c.env.DB, c.get("userId"));
  return c.json({
    configured: stravaApp(c.env) !== null,
    connected: connection !== null,
    athlete_name: connection?.athlete_name ?? null,
    retention_days: retentionDays(c.env.STRAVA_DATA_RETENTION_DAYS),
  });
});

stravaRouter.post("/authorize", requireUser, async (c) => {
  const app = stravaApp(c.env);
  if (!app) return fail("Strava is not configured on this server", 501);
  const state = STATE_PREFIX + crypto.randomUUID();
  await insertIntegrationAuthState(c.env.DB, state, c.get("userId"), Date.now() + 10 * 60 * 1000);
  const redirectUri = `${new URL(c.req.url).origin}/integrations/strava/callback`;
  return c.json({ redirect_url: authorizeUrl(app, redirectUri, state) });
});

// Strava redirects here with no session, so the code goes back to the web app, which
// completes the link signed in. Otherwise anyone sent an authorize link would connect
// their Strava to the sender's account.
stravaRouter.get("/callback", (c) => {
  const query = new URL(c.req.url).searchParams;
  const target = new URL("/integrations", c.env.ALLOWED_ORIGIN);
  const code = query.get("code");
  const state = query.get("state");
  if (query.get("error") || !code || !state) {
    target.searchParams.set("strava_error", query.get("error") ?? "missing_params");
  } else {
    target.searchParams.set("strava_code", code);
    target.searchParams.set("strava_state", state);
    target.searchParams.set("strava_scope", query.get("scope") ?? "");
  }
  return c.redirect(target.toString(), 302);
});

stravaRouter.post("/complete", requireUser, async (c) => {
  const app = stravaApp(c.env);
  if (!app) return fail("Strava is not configured on this server", 501);
  const { code, state, scope } = await body(c.req.raw);
  if (typeof code !== "string" || typeof state !== "string" || !state.startsWith(STATE_PREFIX)) {
    return fail("code and state are required", 400);
  }
  const pending = await getAndDeleteIntegrationAuthState(c.env.DB, state);
  if (!pending || pending.expires_at < Date.now() || pending.user_id !== c.get("userId")) {
    return fail("The connection request expired. Please try again.", 400);
  }
  if (typeof scope !== "string" || !/activity:read/.test(scope)) {
    return fail("Strava didn't grant access to activities. Connect again and leave that box ticked.", 400);
  }
  try {
    await storeTokens(c.env, c.get("userId"), await exchangeCode(app, code));
  } catch (err) {
    return stravaFailure(err);
  }
  return c.json({ success: true });
});

stravaRouter.delete("/", requireUser, async (c) => {
  await disconnect(c.env, c.get("userId"));
  return c.json({ success: true });
});

stravaRouter.post("/import", requireUser, async (c) => {
  const app = stravaApp(c.env);
  if (!app) return fail("Strava is not configured on this server", 501);
  const { date } = await body(c.req.raw);
  if (!isIsoDate(date)) return fail("date must be an ISO date", 400);
  try {
    return c.json(await importDay(c.env, app, c.get("userId"), date));
  } catch (err) {
    return stravaFailure(err);
  }
});
