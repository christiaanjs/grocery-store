import type { ProductDetail } from "../../supermarkets/types.ts";
// The single view of an ingredient: its names, pantry entry, nutrition and product.
import type { ToolDefinition, ToolResult } from "../../types.ts";
import { lookupProducts, type PriceOptions } from "../../supermarkets/price-cache.ts";
import {
  getIngredientMacrosByName,
  listIngredientMacros,
  listIngredientProducts,
  listPantryItems,
  loadIngredientNames,
  mergeIngredientNames,
  removeIngredientAliases,
} from "../../db/queries.ts";
import { nameKey } from "../../../types/ingredients.ts";
import { toMacrosData } from "./nutrition.ts";
import { savedStore, toPriceFields, addNutritionHint, usablePanel } from "./supermarket.ts";
import { DEFAULT_PROVIDER_ID, PROVIDERS, getProvider } from "../../supermarkets/index.ts";
import { words } from "../../supermarkets/rank.ts";

export const INGREDIENT_TOOLS: ToolDefinition[] = [
  {
    name: "ingredient_list",
    description:
      "List known ingredients with their other names and whether each is in the pantry, has nutrition and has a linked product. possible_duplicates are names that look like one ingredient; confirm with the user before merging them.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ingredient_get",
    description: "Everything known about one ingredient: its names, pantry entry, nutrition profile and linked product with today's price.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Any of the ingredient's names." },
        provider: { type: "string", enum: PROVIDERS.map((p) => p.id), description: "Supermarket chain to price with." },
      },
      required: ["name"],
    },
  },
  {
    name: "ingredient_merge",
    description:
      "Treat several names as one ingredient, so pantry, meals, nutrition and prices match across them. Nothing is deleted, and ingredient_unmerge reverses it.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The name to show for the ingredient." },
        aliases: { type: "array", items: { type: "string" }, description: "Other names that mean the same thing." },
      },
      required: ["name", "aliases"],
    },
  },
  {
    name: "ingredient_unmerge",
    description: "Stop treating these other names as part of their ingredient.",
    inputSchema: {
      type: "object",
      properties: { aliases: { type: "array", items: { type: "string" } } },
      required: ["aliases"],
    },
  },
];

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : [];

// Ignores case, plurals and the yogurt/yoghurt spelling.
const looseKey = (name: string) => words(name).join(" ").replace(/yogurt/g, "yoghurt");

async function listIngredients(db: D1Database, householdId: string): Promise<ToolResult> {
  const [names, pantry, macros, links] = await Promise.all([
    loadIngredientNames(db, householdId),
    listPantryItems(db, householdId),
    listIngredientMacros(db, householdId),
    listIngredientProducts(db, householdId, DEFAULT_PROVIDER_ID),
  ]);
  const all = new Map<string, string>(); // ingredient key -> display name
  for (const name of [...pantry, ...macros, ...links].map((r) => r.name)) {
    if (!all.has(names.key(name))) all.set(names.key(name), names.display(name));
  }
  const has = (records: { name: string }[], key: string) => records.some((r) => names.key(r.name) === key);

  const similar = new Map<string, string[]>();
  for (const name of all.values()) similar.set(looseKey(name), [...(similar.get(looseKey(name)) ?? []), name]);

  return json({
    ingredients: [...all]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, name]) => ({
        name,
        aliases: names.aliases(name),
        in_pantry: has(pantry, key),
        has_nutrition: has(macros, key),
        has_product: has(links, key),
      })),
    possible_duplicates: [...similar.values()].filter((group) => group.length > 1),
  });
}

async function getIngredient(
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
  options?: PriceOptions,
): Promise<ToolResult> {
  const asked = typeof args["name"] === "string" ? args["name"].trim() : "";
  if (asked === "") return fail("name is required");
  const providerId = args["provider"] ?? DEFAULT_PROVIDER_ID;
  const provider = typeof providerId === "string" ? getProvider(providerId) : undefined;
  if (!provider) return fail(`Unknown provider — use one of: ${PROVIDERS.map((p) => p.id).join(", ")}`);

  const [names, pantry, macros, links, store] = await Promise.all([
    loadIngredientNames(db, householdId),
    listPantryItems(db, householdId),
    getIngredientMacrosByName(db, householdId, asked),
    listIngredientProducts(db, householdId, provider.id),
    savedStore(db, householdId, provider),
  ]);
  const link = names.pick(asked, links, (l) => l.name);
  let product: Record<string, unknown> | null = null;
  let priceNote: string | undefined;
  if (link) {
    product = { product_id: link.product_id, label: link.label, url: provider.productUrl(link.product_id) };
    if (!store) {
      priceNote = `No ${provider.name} store selected`;
    } else {
      const hit = (await lookupProducts(db, provider, store.id, [link.product_id], options)).found.get(link.product_id);
      if (hit) {
        Object.assign(product, {
          size: hit.product.size,
          store: store.name,
          // A batch price lookup doesn't say whether there is a panel.
          ...(hit.product.nutrition
            ? { has_nutrition: usablePanel({ ...hit.product, nutrition: hit.product.nutrition } as ProductDetail) !== null }
            : {}),
          ...toPriceFields(hit.product),
        });
        if (hit.asOf) priceNote = `Price from ${hit.asOf.slice(0, 10)}`;
      } else {
        priceNote = "Couldn't get a price at this store";
      }
    }
  }
  const key = names.key(asked);
  return json({
    name: names.display(asked),
    aliases: names.aliases(asked),
    pantry: pantry
      .filter((p) => names.key(p.name) === key)
      .map((p) => ({ name: p.name, in_stock: p.in_stock === 1, quantity: p.quantity, unit: p.unit })),
    nutrition: macros ? toMacrosData(macros) : null,
    product,
    ...(priceNote ? { price_note: priceNote } : {}),
    ...(macros ? {} : { nutrition_note: `No nutrition saved. ${addNutritionHint(names.display(asked))}` }),
  });
}

export async function handleIngredientTool(
  name: string,
  args: Record<string, unknown>,
  db: D1Database,
  householdId: string,
  options?: PriceOptions,
): Promise<ToolResult> {
  if (name === "ingredient_list") return listIngredients(db, householdId);
  if (name === "ingredient_get") return getIngredient(args, db, householdId, options);

  const aliases = strings(args["aliases"]);
  if (aliases.length === 0) return fail("aliases must be a non-empty array of names");
  if (name === "ingredient_unmerge") return json({ removed: await removeIngredientAliases(db, householdId, aliases) });

  const main = typeof args["name"] === "string" ? args["name"].trim() : "";
  if (main === "") return fail("name is required");
  if (aliases.every((a) => nameKey(a) === nameKey(main))) return fail("Give a name that differs from the main one");
  await mergeIngredientNames(db, householdId, main, aliases);
  return getIngredient({ name: main }, db, householdId);
}
