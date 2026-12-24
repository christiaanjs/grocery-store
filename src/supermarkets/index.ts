import { FoodstuffsProvider, NEW_WORLD } from "./foodstuffs.ts";
import type { SupermarketProvider } from "./types.ts";

// Add a chain by implementing SupermarketProvider and listing it here.
export const PROVIDERS: readonly SupermarketProvider[] = [new FoodstuffsProvider(NEW_WORLD)];

/** Used when a tool call doesn't name a provider. */
export const DEFAULT_PROVIDER_ID = "newworld";

export function getProvider(id: string): SupermarketProvider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}
