import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { loadTicks, saveTicks } from "./ticks.ts";

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("grocery ticks", () => {
  it("survives a reload, dropping ticks over a day old", () => {
    const now = Date.now();
    saveTicks({ milk: now, eggs: now - 25 * 60 * 60 * 1000 });
    expect(loadTicks(now)).toEqual({ milk: now });
  });

  it("ignores a damaged value", () => {
    store.set("grocery_ticks", "not json");
    expect(loadTicks()).toEqual({});
  });
});
