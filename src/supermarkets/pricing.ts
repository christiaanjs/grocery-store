// What buying a product for a grocery-list line would cost.
import type { Pricing } from "./types.ts";
import { toBaseAmount, type BaseAmount } from "../../types/units.ts";

export interface Purchase {
  packs?: number; // for products sold by the pack or piece
  kg?: number; // for products sold by weight
  cost?: number;
  note?: string;
}

export interface Amount {
  kind: BaseAmount["kind"];
  value: number;
  pieces?: number; // in a multipack sized by weight or volume, e.g. 15 for "15 x 43g"
}

/** Parses a pack size such as "800g", "1.5l", "6 x 330ml", "18pk" or "ea". */
export function parsePackSize(size: string): Amount | null {
  const text = size.trim().toLowerCase();
  if (text === "ea") return { kind: "count", value: 1 };
  const match = /^(?:(\d+)\s*x\s*)?(\d+(?:\.\d+)?)\s*(g|kg|ml|l|pk)$/.exec(text);
  if (!match) return null;
  const each = match[3] === "pk" ? toBaseAmount(Number(match[2]), "count") : toBaseAmount(Number(match[2]), match[3]);
  if (!each || each.value <= 0) return null;
  const multiple = match[1] === undefined ? undefined : Number(match[1]);
  return {
    kind: each.kind,
    value: each.value * (multiple ?? 1),
    ...(multiple !== undefined && each.kind !== "count" ? { pieces: multiple } : {}),
  };
}

// How many packs `need` comes to, unrounded. Undefined when they can't be compared.
function packsFor(need: BaseAmount, pack: Amount | null, piece: Amount | undefined): number | undefined {
  if (need.kind === "pack") return need.value;
  if (!pack) return undefined;
  if (need.kind === pack.kind) return need.value / pack.value;
  if (need.kind !== "count") return undefined;
  if (pack.pieces) return need.value / pack.pieces;
  return piece && piece.kind === pack.kind ? (need.value * piece.value) / pack.value : undefined;
}

function gramsFor(need: BaseAmount, product: { averageUnitGrams?: number }, piece: Amount | undefined) {
  if (need.kind === "g") return need.value;
  const each = product.averageUnitGrams ?? (piece?.kind === "g" ? piece.value : undefined);
  return need.kind === "count" && each ? need.value * each : undefined;
}

const cents = (dollars: number) => Math.round(dollars * 100) / 100;

function packCost(packs: number, price: number, multiBuy: Pricing["multiBuy"]): number {
  if (!multiBuy) return cents(packs * price);
  const eligible = multiBuy.limit ? Math.min(packs, multiBuy.limit) : packs;
  const groups = Math.floor(eligible / multiBuy.quantity);
  return cents(groups * multiBuy.total + (packs - groups * multiBuy.quantity) * price);
}

/** `piece` is the size of one of the ingredient, used when a count meets a pack sold by size. */
export function estimatePurchase(
  item: { quantity?: number; unit?: string },
  product: Pricing & { size?: string; averageUnitGrams?: number },
  piece?: Amount,
): Purchase {
  const { price } = product;
  if (price === undefined) return { note: "No price listed" };
  const need = item.quantity !== undefined && item.quantity > 0 ? toBaseAmount(item.quantity, item.unit) : null;

  if (product.soldBy === "kg") {
    const grams = need ? gramsFor(need, product, piece) : undefined;
    if (grams === undefined) return { note: "Sold by weight — give a weight to price it" };
    const kg = Math.round(grams) / 1000;
    return { kg, cost: cents(kg * price) };
  }

  const wanted = need ? packsFor(need, product.size ? parsePackSize(product.size) : null, piece) : undefined;
  if (wanted !== undefined) {
    // The tolerance stops float error from adding a pack to an exact multiple.
    const packs = Math.max(1, Math.ceil(wanted - 1e-9));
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
  piece?: Amount,
): number | undefined {
  const { price } = product;
  if (price === undefined || item.quantity === undefined) return undefined;
  const need = toBaseAmount(item.quantity, item.unit);
  if (!need) return undefined;
  if (product.soldBy === "kg") {
    const grams = gramsFor(need, product, piece);
    return grams === undefined ? undefined : (grams / 1000) * price;
  }
  const packs = packsFor(need, product.size ? parsePackSize(product.size) : null, piece);
  return packs === undefined ? undefined : packs * price;
}

/** The size of one piece from a nutrition profile. */
export function pieceSize(profile: { unit_size: number | null; unit_size_unit: string | null } | undefined): Amount | undefined {
  if (!profile?.unit_size) return undefined;
  const size = toBaseAmount(profile.unit_size, profile.unit_size_unit ?? "g");
  return size ? { kind: size.kind, value: size.value } : undefined;
}
