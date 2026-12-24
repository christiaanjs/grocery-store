import { SELF, env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  vi.spyOn(env.AI!, "run").mockResolvedValue({ shape: [1, 768], data: [new Array(768).fill(0)] } as never);
  vi.spyOn(env.MEAL_EMBEDDINGS!, "upsert").mockResolvedValue({ mutationId: "mock" } as never);
  vi.spyOn(env.MEAL_EMBEDDINGS!, "deleteByIds").mockResolvedValue({ mutationId: "mock" } as never);
});

afterAll(() => {
  vi.restoreAllMocks();
});

async function call(tool: string, args: Record<string, unknown> = {}) {
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dev-Token": "test-token" },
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

type Meal = { date: string; slot: string; name: string; servings?: number; ingredients?: unknown[]; steps?: string[] };

const get = (date: string) => data<Meal[]>("meal_plan_get", { date });
const set = (...meals: Record<string, unknown>[]) => data<Meal[]>("meal_plan_set", { meals });

describe("meal slots", () => {
  const DAY = "2027-03-01";

  it("keeps one meal per slot, in the order eaten, with dinner the default", async () => {
    await set(
      { date: DAY, name: "curry" },
      { date: DAY, slot: "lunch", name: "soup" },
      { date: DAY, slot: "breakfast", name: "porridge" },
    );
    expect((await get(DAY)).map((m) => [m.slot, m.name])).toEqual([
      ["breakfast", "porridge"],
      ["lunch", "soup"],
      ["dinner", "curry"],
    ]);
  });

  it("clears one slot, or the whole day without one", async () => {
    await set({ date: DAY, slot: "lunch" });
    expect((await get(DAY)).map((m) => m.slot)).toEqual(["breakfast", "dinner"]);
    await data("meal_plan_delete", { dates: [DAY], slot: "breakfast" });
    expect((await get(DAY)).map((m) => m.slot)).toEqual(["dinner"]);
    await set({ date: DAY });
    expect(await get(DAY)).toEqual([]);
  });

  it("keeps the recipe and servings that an update leaves out", async () => {
    const date = "2027-03-02";
    await set({ date, name: "dhal", servings: 4, ingredients: [{ name: "lentils", quantity: 1, unit: "cup" }], steps: ["cook"] });
    const [renamed] = await set({ date, name: "red lentil dhal" });
    expect(renamed).toMatchObject({ name: "red lentil dhal", servings: 4, steps: ["cook"] });
    expect(renamed!.ingredients).toHaveLength(1);
    const [emptied] = await set({ date, name: "red lentil dhal", servings: null, steps: [] });
    expect(emptied!.servings).toBeUndefined();
    expect(emptied!.steps).toEqual([]);
  });

  it("rejects impossible dates, unknown slots and unknown units", async () => {
    for (const meal of [
      { date: "2027-13-45", name: "x" },
      { date: "2027-02-30", name: "x" },
      { date: DAY, slot: "brunch", name: "x" },
      { date: DAY, name: "x", ingredients: [{ name: "salt", quantity: 1, unit: "smidgen" }] },
    ]) {
      expect((await call("meal_plan_set", { meals: [meal] })).isError, JSON.stringify(meal)).toBe(true);
    }
    expect(await get(DAY)).toEqual([]);
  });

  it("moves a meal and its rating, swapping with what is there", async () => {
    const a = "2027-03-03";
    const b = "2027-03-04";
    await set({ date: a, name: "tacos" }, { date: b, name: "pasta" });
    await data("meal_feedback_set", { date: a, rating: 5 });
    await data("meal_feedback_set", { date: b, rating: 2 });

    await data("meal_plan_move", { from_date: a, to_date: b });
    expect((await get(a))[0]!.name).toBe("pasta");
    expect((await get(b))[0]!.name).toBe("tacos");
    expect(await data("meal_feedback_get", { date: a })).toMatchObject({ rating: 2 });
    expect(await data("meal_feedback_get", { date: b })).toMatchObject({ rating: 5 });

    await data("meal_plan_move", { from_date: b, to_date: b, to_slot: "lunch" });
    expect((await get(b)).map((m) => m.slot)).toEqual(["lunch"]);
    expect(await data("meal_feedback_get", { date: b })).toMatchObject({ slot: "lunch", rating: 5 });
  });

  it("asks which meal is meant when a day has several and none is dinner", async () => {
    const date = "2027-03-05";
    await set({ date, slot: "breakfast", name: "eggs" }, { date, slot: "lunch", name: "salad" });
    expect((await call("meal_feedback_set", { date, rating: 4 })).text).toContain("pass slot");
    await data("meal_feedback_set", { date, slot: "lunch", rating: 4 });
    expect(await data("meal_feedback_get", { date, slot: "lunch" })).toMatchObject({ rating: 4 });
  });

  it("logs one person's share of the recipe", async () => {
    const date = "2027-03-06";
    await data("ingredient_macros_set", { name: "slot rice", calories: 360, protein_g: 7 });
    await set({ date, name: "rice bowl", servings: 4, ingredients: [{ name: "slot rice", quantity: 400, unit: "g" }] });
    const logged = await data<{ totals: { calories: number }; entries: { meal_category: string }[] }>(
      "food_log_log_meal",
      { date },
    );
    expect(logged.totals.calories).toBe(360);
    expect(logged.entries[0]!.meal_category).toBe("dinner");
    const two = await data<{ totals: { calories: number } }>("food_log_log_meal", {
      date,
      log_date: "2027-03-07",
      portions: 2,
    });
    expect(two.totals.calories).toBe(720);
  });

  it("evaluates a day's meals together, using the saved servings", async () => {
    const date = "2027-03-08";
    await data("ingredient_macros_set", { name: "slot oats", calories: 400 });
    await data("plan_targets_set", { servings: 2, per_day: { calories: { min: 300 } } });
    await set(
      { date, slot: "breakfast", name: "porridge", ingredients: [{ name: "slot oats", quantity: 100, unit: "g" }] },
      { date, name: "more porridge", ingredients: [{ name: "slot oats", quantity: 100, unit: "g" }] },
    );
    const result = await data<{ days: { slots: string[]; per_person: { calories: number } }[] }>(
      "meal_plan_evaluate",
      { date_from: date, date_to: date },
    );
    expect(result.days[0]).toMatchObject({ slots: ["breakfast", "dinner"], per_person: { calories: 400 } });
    await data("plan_targets_set", { servings: null });
  });

  it("lists what the pantry is short of, converting units", async () => {
    const date = "2027-03-09";
    await data("pantry_update", { name: "slot garlic", quantity: 4, unit: "clove", in_stock: true });
    await data("pantry_update", { name: "slot spinach", quantity: 100, unit: "g", in_stock: true });
    await data("pantry_update", { name: "slot oil", quantity: 500, unit: "ml", in_stock: true });
    await data("pantry_update", { name: "slot flour", in_stock: true });
    await set(
      {
        date,
        name: "a",
        ingredients: [
          { name: "slot garlic", quantity: 8, unit: "clove" },
          { name: "slot spinach", quantity: 0.22, unit: "kg" },
          { name: "slot oil", quantity: 2, unit: "tbsp" },
          { name: "slot flour", quantity: 900, unit: "g" },
          { name: "slot milk", quantity: 1, unit: "cup" },
        ],
      },
      { date, slot: "lunch", name: "b", ingredients: [{ name: "slot milk", quantity: 100, unit: "ml" }] },
    );
    const list = await data<{ name: string; quantity?: number; unit?: string; have?: number }[]>("grocery_list", {
      date_from: date,
      date_to: date,
      include_keep_in_stock: false,
    });
    expect(list.map(({ name, quantity, unit, have }) => ({ name, quantity, unit, have }))).toEqual([
      { name: "slot garlic", quantity: 4, unit: "clove", have: 4 },
      { name: "slot milk", quantity: 350, unit: "ml" },
      { name: "slot spinach", quantity: 0.12, unit: "kg", have: 0.1 },
    ]);
  });
});
