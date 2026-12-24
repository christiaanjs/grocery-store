// What buying a product for a grocery-list line would cost.
import type { Pricing } from "./types.ts";

export interface Purchase {
  packs?: number; // for products sold by the pack or piece
  kg?: number; // for products sold by weight
  cost?: number;
  note?: string;
}

const MASS_G: Record<string, number> = { g: 1, gram: 1, grams: 1, kg: 1000, kilogram: 1000, kilograms: 1000 };
const VOLUME_ML: Record<string, number> = {
  ml: 1, millilitre: 1, millilitres: 1, milliliter: 1, milliliters: 1,
  l: 1000, litre: 1000, litres: 1000, liter: 1000, liters: 1000,
};
const COUNT_UNITS = new Set(["", "count", "ea", "each", "x", "piece", "pieces", "pc", "pcs", "pk", "pack", "packs"]);

interface Amount {
  kind: "g" | "ml" | "count";
  value: number;
}

function toAmount(quantity: number, unit: string): Amount | null {
  const u = unit.trim().toLowerCase();
  if (u in MASS_G) return { kind: "g", value: quantity * MASS_G[u]! };
  if (u in VOLUME_ML) return { kind: "ml", value: quantity * VOLUME_ML[u]! };
  return COUNT_UNITS.has(u) ? { kind: "count", value: quantity } : null;
}

/** Parses a pack size such as "800g", "1.5l", "6 x 330ml", "18pk" or "ea". */
export function parsePackSize(size: string): Amount | null {
  const text = size.trim().toLowerCase();
  if (text === "ea") return { kind: "count", value: 1 };
  const match = /^(?:(\d+)\s*x\s*)?(\d+(?:\.\d+)?)\s*(g|kg|ml|l|pk)$/.exec(text);
  if (!match) return null;
  const amount = toAmount(Number(match[2]), match[3]!);
  if (!amount || amount.value <= 0) return null;
  return { kind: amount.kind, value: amount.value * Number(match[1] ?? 1) };
}

const cents = (dollars: number) => Math.round(dollars * 100) / 100;

function packCost(packs: number, price: number, multiBuy: Pricing["multiBuy"]): number {
  if (!multiBuy) return cents(packs * price);
  const eligible = multiBuy.limit ? Math.min(packs, multiBuy.limit) : packs;
  const groups = Math.floor(eligible / multiBuy.quantity);
  return cents(groups * multiBuy.total + (packs - groups * multiBuy.quantity) * price);
}

export function estimatePurchase(
  item: { quantity?: number; unit?: string },
  product: Pricing & { size?: string; averageUnitGrams?: number },
): Purchase {
  const { price } = product;
  if (price === undefined) return { note: "No price listed" };
  const need = item.quantity !== undefined && item.quantity > 0 ? toAmount(item.quantity, item.unit ?? "") : null;

  if (product.soldBy === "kg") {
    let grams: number | undefined;
    if (need?.kind === "g") grams = need.value;
    if (need?.kind === "count" && product.averageUnitGrams) grams = need.value * product.averageUnitGrams;
    if (grams === undefined) return { note: "Sold by weight — give a weight to price it" };
    const kg = Math.round(grams) / 1000;
    return { kg, cost: cents(kg * price) };
  }

  const pack = product.size ? parsePackSize(product.size) : null;
  if (need && pack && need.kind === pack.kind) {
    // The tolerance stops float error from adding a pack to an exact multiple.
    const packs = Math.max(1, Math.ceil(need.value / pack.value - 1e-9));
    return { packs, cost: packCost(packs, price, product.multiBuy) };
  }
  return {
    packs: 1,
    cost: packCost(1, price, product.multiBuy),
    note: item.quantity !== undefined ? "Amount doesn't match the pack size — assumed one" : undefined,
  };
}

/**
 * The cost of just the amount a recipe uses, ignoring that packs are bought whole and
 * multi-buys. Undefined when the amount can't be compared with what's sold.
 */
export function usedCost(
  item: { quantity?: number; unit?: string },
  product: Pricing & { size?: string; averageUnitGrams?: number },
): number | undefined {
  const { price } = product;
  if (price === undefined || item.quantity === undefined) return undefined;
  const need = toAmount(item.quantity, item.unit ?? "");
  if (!need) return undefined;
  if (product.soldBy === "kg") {
    if (need.kind === "g") return (need.value / 1000) * price;
    if (need.kind === "count" && product.averageUnitGrams) return ((need.value * product.averageUnitGrams) / 1000) * price;
    return undefined;
  }
  const pack = product.size ? parsePackSize(product.size) : null;
  return pack && pack.kind === need.kind ? (need.value / pack.value) * price : undefined;
}
