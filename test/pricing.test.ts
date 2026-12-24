import { describe, expect, it } from "vitest";
import { estimatePurchase, parsePackSize } from "../src/supermarkets/pricing.ts";

describe("parsePackSize", () => {
  it("reads the common formats", () => {
    expect(parsePackSize("800g")).toEqual({ kind: "g", value: 800 });
    expect(parsePackSize("1.5l")).toEqual({ kind: "ml", value: 1500 });
    expect(parsePackSize("6 x 330ml")).toEqual({ kind: "ml", value: 1980, pieces: 6 });
    expect(parsePackSize("18pk")).toEqual({ kind: "count", value: 18 });
    expect(parsePackSize("ea")).toEqual({ kind: "count", value: 1 });
    expect(parsePackSize("40 sheets")).toBeNull();
  });
});

describe("estimatePurchase", () => {
  const pack = { soldBy: "each" as const, price: 3, size: "500g" };

  it("rounds up to whole packs", () => {
    expect(estimatePurchase({ quantity: 600, unit: "g" }, pack)).toEqual({ packs: 2, cost: 6 });
  });

  it("assumes one pack when the units can't be compared", () => {
    expect(estimatePurchase({ quantity: 2, unit: "cups" }, pack)).toMatchObject({ packs: 1, cost: 3 });
    expect(estimatePurchase({}, pack)).toEqual({ packs: 1, cost: 3, note: undefined });
  });

  it("applies a multi-buy to whole groups, up to its limit", () => {
    const multi = { ...pack, multiBuy: { quantity: 2, total: 5, limit: 2 } };
    expect(estimatePurchase({ quantity: 2500, unit: "g" }, multi)).toMatchObject({ packs: 5, cost: 14 });
  });

  it("prices weighed goods per kg, using the average weight for counts", () => {
    const loose = { soldBy: "kg" as const, price: 10, averageUnitGrams: 200 };
    expect(estimatePurchase({ quantity: 750, unit: "g" }, loose)).toEqual({ kg: 0.75, cost: 7.5 });
    expect(estimatePurchase({ quantity: 3 }, loose)).toEqual({ kg: 0.6, cost: 6 });
    expect(estimatePurchase({}, loose).cost).toBeUndefined();
  });
});

describe("counting pieces against packs sold by size", () => {
  const wraps = { soldBy: "each" as const, price: 5, size: "8 x 40g" };

  it("uses the count in a multipack", () => {
    expect(estimatePurchase({ quantity: 10, unit: "count" }, wraps)).toEqual({ packs: 2, cost: 10 });
  });

  it("uses the ingredient's piece size otherwise", () => {
    const bag = { soldBy: "each" as const, price: 4, size: "500g" };
    expect(estimatePurchase({ quantity: 6 }, bag, { kind: "g", value: 100 })).toEqual({ packs: 2, cost: 8 });
    expect(estimatePurchase({ quantity: 6 }, bag).note).toContain("assumed one");
  });

  it("takes a can as a pack", () => {
    expect(estimatePurchase({ quantity: 3, unit: "can" }, { soldBy: "each", price: 2, size: "400g" })).toEqual({ packs: 3, cost: 6 });
  });
});
