// Grocery list ticks, kept on this device so they survive the app being closed mid-shop.

const STORAGE_KEY = "grocery_ticks";

// Long enough for any shop; short enough that next week's list doesn't arrive ticked.
const TICK_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Item key → when it was ticked. */
export type Ticks = Record<string, number>;

export function loadTicks(now = Date.now()): Ticks {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof saved !== "object" || saved === null) return {};
    return Object.fromEntries(
      Object.entries(saved).filter(
        (e): e is [string, number] => typeof e[1] === "number" && now - e[1] < TICK_LIFETIME_MS,
      ),
    );
  } catch {
    return {};
  }
}

export function saveTicks(ticks: Ticks): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ticks));
}
