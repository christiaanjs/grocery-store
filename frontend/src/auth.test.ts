import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getValidToken, getAccessToken } from "./auth.ts";

const store = new Map<string, string>();

function signIn(expiresInMs: number) {
  store.set("oauth_client_id", "client");
  store.set("oauth_access_token", "old-access");
  store.set("oauth_refresh_token", "old-refresh");
  store.set("oauth_exp", String(Date.now() + expiresInMs));
}

function respond(status: number, body: unknown) {
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const tokens = { access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 };

beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal("sessionStorage", { removeItem: () => {} });
});

afterEach(() => vi.unstubAllGlobals());

describe("getValidToken", () => {
  it("refreshes once for parallel requests", async () => {
    signIn(-1000);
    const fetchMock = respond(200, tokens);
    const results = await Promise.all([getValidToken(), getValidToken(), getValidToken()]);
    expect(results).toEqual(["new-access", "new-access", "new-access"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stays signed in when the server fails", async () => {
    signIn(-1000);
    respond(503, {});
    await expect(getValidToken()).rejects.toThrow("Could not refresh");
    expect(getAccessToken()).toBe("old-access");

    respond(200, tokens);
    await expect(getValidToken()).resolves.toBe("new-access");
  });

  it("uses the current token if an early refresh fails", async () => {
    signIn(60_000);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(getValidToken()).resolves.toBe("old-access");
  });

  it("signs out when the refresh token is rejected", async () => {
    signIn(-1000);
    respond(400, { error: "invalid_grant" });
    await expect(getValidToken()).resolves.toBeNull();
    expect(getAccessToken()).toBeNull();
  });
});
