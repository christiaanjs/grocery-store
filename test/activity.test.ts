import { SELF, env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expiredBefore, retentionDays } from "../src/strava/retention.ts";
import worker from "../src/index.ts";

const headers = { "Content-Type": "application/json", "X-Dev-Token": "test-token" };

async function call(tool: string, args: Record<string, unknown> = {}) {
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
  });
  const body = (await res.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
  return { text: body.result.content[0]!.text, isError: body.result.isError === true };
}

async function data<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await call(tool, args);
  expect(result.isError, result.text).toBe(false);
  return JSON.parse(result.text) as T;
}

type Day = {
  entries: { id: string; source: string; name: string; calories: number }[];
  activity_calories: number;
  eaten_back: number;
  calorie_target?: { min?: number; max?: number };
};

const rest = (path: string, init: RequestInit = {}) =>
  SELF.fetch(`http://localhost/integrations/strava${path}`, { redirect: "manual", ...init, headers });
const post = (path: string, body: unknown) => rest(path, { method: "POST", body: JSON.stringify(body) });

// Stands in for strava.com; `activities` is what the athlete has there.
function mockStrava(activities: { id: number; name: string; start_date_local: string; calories?: number }[]) {
  const seen: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input));
    seen.push(url.pathname);
    if (url.pathname === "/oauth/token") {
      return Response.json({ access_token: "a", refresh_token: "r", expires_at: 4_000_000_000, athlete: { firstname: "Sam" } });
    }
    if (url.pathname === "/oauth/revoke") return new Response(null);
    if (url.pathname === "/api/v3/athlete/activities") {
      return Response.json(activities.map(({ calories: _, ...summary }) => summary));
    }
    const found = activities.find((a) => url.pathname === `/api/v3/activities/${a.id}`);
    return found ? Response.json(found) : new Response(null, { status: 404 });
  });
  return seen;
}

async function connect() {
  const { redirect_url } = (await (await post("/authorize", {})).json()) as { redirect_url: string };
  const state = new URL(redirect_url).searchParams.get("state")!;
  const res = await post("/complete", { code: "c", state, scope: "read,activity:read_all" });
  expect(res.status).toBe(200);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("activity calories", () => {
  it("adds the eaten-back share of a day's activity to the base target", async () => {
    await data("plan_targets_set", { base_calories: { min: 1800, max: 2000 } });
    await data("activity_log", { date: "2027-03-01", name: "run", calories: 600 });
    let day = await data<Day>("activity_get", { date: "2027-03-01" });
    expect(day).toMatchObject({ activity_calories: 600, eaten_back: 300, calorie_target: { min: 2100, max: 2300 } });

    await data("activity_settings_set", { calorie_share: 1 });
    day = await data<Day>("activity_get", { date: "2027-03-01" });
    expect(day.calorie_target).toEqual({ min: 2400, max: 2600 });

    await data("activity_delete", { ids: [day.entries[0]!.id] });
    day = await data<Day>("activity_get", { date: "2027-03-01" });
    expect(day).toMatchObject({ activity_calories: 0, calorie_target: { min: 1800, max: 2000 } });
  });

  it("rejects bad values", async () => {
    expect((await call("activity_log", { date: "2027-02-30", calories: 1 })).isError).toBe(true);
    expect((await call("activity_log", { date: "2027-03-01", calories: -1 })).isError).toBe(true);
    expect((await call("activity_settings_set", { calorie_share: 50 })).isError).toBe(true);
    expect((await call("plan_targets_set", { base_calories: { min: 2, max: 1 } })).isError).toBe(true);
  });
});

describe("Strava", () => {
  const date = "2027-04-01";
  const ride = { id: 1, name: "ride", start_date_local: `${date}T07:00:00Z`, calories: 500.4 };

  it("sends the callback back to the web app to finish signed in", async () => {
    const res = await SELF.fetch("http://localhost/integrations/strava/callback?code=c&state=strava_s&scope=activity:read_all", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toContain("/integrations?strava_code=c&strava_state=strava_s");
    expect((await post("/complete", { code: "c", state: "strava_unknown", scope: "activity:read" })).status).toBe(400);
  });

  it("imports a day, replaces it on re-import and leaves manual entries", async () => {
    mockStrava([
      ride,
      { id: 2, name: "yoga", start_date_local: `${date}T18:00:00Z` },
      { id: 3, name: "other day", start_date_local: "2027-04-02T06:00:00Z", calories: 100 },
    ]);
    await connect();
    await data("activity_log", { date, name: "walk", calories: 100 });

    const first = await post("/import", { date });
    expect(await first.json()).toEqual({ imported: 1, without_calories: ["yoga"] });
    await post("/import", { date });
    let day = await data<Day>("activity_get", { date });
    expect(day.entries.map((e) => [e.source, e.name, e.calories])).toEqual([
      ["manual", "walk", 100],
      ["strava", "ride", 500],
    ]);

    await rest("", { method: "DELETE" });
    day = await data<Day>("activity_get", { date });
    expect(day.entries.map((e) => e.name)).toEqual(["walk"]);
  });

  it("keeps the earlier import when a fetch fails", async () => {
    mockStrava([ride]);
    await connect();
    await post("/import", { date });
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 429 }));
    expect((await post("/import", { date })).status).toBe(429);
    expect((await data<Day>("activity_get", { date })).entries.map((e) => e.name)).toContain("ride");
  });

  it("refreshes an expired access token first", async () => {
    const seen = mockStrava([ride]);
    await connect();
    await env.DB.prepare("UPDATE strava_connections SET expires_at = 0").run();
    seen.length = 0;
    expect((await post("/import", { date })).status).toBe(200);
    expect(seen[0]).toBe("/oauth/token");
  });

  it("hides and then purges imports past the retention period", async () => {
    mockStrava([ride]);
    await connect();
    await post("/import", { date });
    await env.DB.prepare("UPDATE activity_entries SET created_at = ? WHERE source = 'strava'")
      .bind(Date.now() - 8 * 86_400_000)
      .run();
    const day = await data<Day>("activity_get", { date });
    expect(day.entries.some((e) => e.source === "strava")).toBe(false);

    await worker.scheduled({} as ScheduledController, env as never);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM activity_entries WHERE source = 'strava'").first<{ n: number }>();
    expect(left!.n).toBe(0);
  });

  it("reads the retention setting", () => {
    expect([undefined, "30", "0", "junk", "-1"].map(retentionDays)).toEqual([7, 30, null, 7, 7]);
    expect(expiredBefore("0")).toBe(0);
    expect(expiredBefore("1", 100_000_000)).toBe(13_600_000);
  });
});
