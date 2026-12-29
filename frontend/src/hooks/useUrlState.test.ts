import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { parseUrl, rememberTab } from "./useUrlState.ts";

const store = new Map<string, string>();
const visit = (pathname: string) => vi.stubGlobal("window", { location: { pathname, search: "" } });

beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("parseUrl tab", () => {
  it("restores the last tab at the root", () => {
    rememberTab("pantry");
    visit("/");
    expect(parseUrl().tab).toBe("pantry");
  });

  it("prefers a tab named in the path", () => {
    rememberTab("pantry");
    visit("/meal-plan");
    expect(parseUrl().tab).toBe("meals");
  });

  it("defaults to the meal plan", () => {
    visit("/");
    expect(parseUrl().tab).toBe("meals");
  });
});
