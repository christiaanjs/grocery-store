// Reorders a chain's popularity-ordered results so that the plain staple comes first:
// a search for "milk" should lead with milk, not the most popular flavoured milk.
import type { ProductSummary } from "./types.ts";

const BABY_WORDS = new Set(["baby", "toddler", "infant", "formula", "kid"]);

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.replace(/ies$/, "y").replace(/(?<=[^s])s$/, ""));
}

function score(product: ProductSummary, query: string[]): number {
  const wanted = new Set(query);
  const head = query[query.length - 1];
  const categories = (product.categories ?? []).map(words);
  let total = 0;
  // A category that *is* what was asked for ("Milk", but not "Flavoured Milk").
  const inCategory = categories.some((c) => c.includes(head!) && c.every((w) => wanted.has(w)));
  if (inCategory) total += 4;
  const name = words(product.name ?? "");
  // Loose produce ("Bananas", sold by the kg) sometimes has no categories at all. A product
  // merely *named* "Bananas" in another category (lollies) gets much less.
  if (name.length === query.length && name.every((w) => wanted.has(w))) {
    total += categories.length === 0 ? (product.soldBy === "kg" ? 7 : 6) : 2;
  }
  // Among otherwise equal products, the plainer name wins ("Trim Milk" over "Protein+ Lite Milk").
  total -= 0.1 * name.filter((w) => !wanted.has(w)).length;
  // With a qualifier ("chocolate milk"), the product named for all of it beats the plain staple.
  if (query.length > 1 && query.every((w) => name.includes(w))) total += 5;
  // Baby food sorts last unless it's what was asked for.
  if (categories.some((c) => c.includes("baby"))) total += query.some((w) => BABY_WORDS.has(w)) ? 5 : -8;
  return total;
}

export function rankByRelevance(products: ProductSummary[], query: string): ProductSummary[] {
  const asked = words(query);
  if (asked.length === 0) return products;
  // Array.sort is stable, so popularity still orders products with the same score.
  const seen = new Map<string, number>();
  return products
    .map((product) => {
      // Spread same-named products (other brands and sizes) out, so the top few show a choice.
      const name = words(product.name ?? "").join(" ");
      const repeats = seen.get(name) ?? 0;
      seen.set(name, repeats + 1);
      return { product, score: score(product, asked) - 0.15 * repeats };
    })
    .sort((a, b) => b.score - a.score)
    .map((r) => r.product);
}
