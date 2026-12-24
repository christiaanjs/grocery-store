import { describe, expect, it } from "vitest";
import { rankByRelevance } from "../src/supermarkets/rank.ts";
import type { ProductSummary } from "../src/supermarkets/types.ts";

const product = (name: string, ...categories: string[]): ProductSummary => ({
  productId: name,
  name,
  categories,
  onSpecial: false,
  soldBy: "each",
});

const names = (list: ProductSummary[], query: string) => rankByRelevance(list, query).map((p) => p.name);

describe("rankByRelevance", () => {
  it("puts the staple's own category first and baby food last", () => {
    const list = [
      product("Banana Porridge", "Baby & Toddler", "Baby & Toddler Food", "Baby Food 6+ months"),
      product("Banana Bread", "Bakery", "Cakes, Muffins & Desserts", "Cakes & Muffins"),
      product("Bananas", "Fruit & Vegetables", "Fruit", "Bananas"),
    ];
    expect(names(list, "bananas")).toEqual(["Bananas", "Banana Bread", "Banana Porridge"]);
    expect(names(list, "baby banana")[0]).toBe("Banana Porridge");
  });

  it("does not treat flavoured milk as milk", () => {
    const list = [
      product("Chocolate Milk", "Hot & Cold Drinks", "Hot Chocolate & Milk Drinks", "Flavoured Milk"),
      product("Trim Milk", "Fridge, Deli & Eggs", "Milk", "Fresh Milk"),
    ];
    expect(names(list, "milk")).toEqual(["Trim Milk", "Chocolate Milk"]);
    expect(names(list, "chocolate milk")[0]).toBe("Chocolate Milk");
  });

  it("ranks uncategorised loose produce first, and plainer names before fussier ones", () => {
    const list = [
      product("Organic Fairtrade Bananas", "Fruit & Vegetables", "Fruit", "Bananas"),
      product("Bananas", "Pantry", "Lollies, Sweets & Licorice"),
      { ...product("Bananas"), productId: "loose", categories: [], soldBy: "kg" as const },
    ];
    expect(rankByRelevance(list, "bananas").map((p) => p.productId)).toEqual(["loose", "Organic Fairtrade Bananas", "Bananas"]);
    const milks = [product("Protein+ Lite Milk", "Milk"), product("Trim Milk", "Milk")];
    expect(names(milks, "milk")).toEqual(["Trim Milk", "Protein+ Lite Milk"]);
  });

  it("keeps the chain's order when nothing tells results apart", () => {
    const list = [product("B"), product("A")];
    expect(names(list, "rice")).toEqual(["B", "A"]);
  });
});
