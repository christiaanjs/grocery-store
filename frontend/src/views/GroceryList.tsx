import { useState, useEffect, useCallback, useRef } from "preact/hooks";
import { getGroceryList, bulkUpdatePantry, getGoogleIntegrationStatus, exportGroceryListToKeep, priceGroceryList, AuthError } from "../api.ts";
import type { GroceryItem, GroceryPricing, PricedGroceryItem } from "../api.ts";
import { ProductPicker } from "./ProductPicker.tsx";
import { localDateStr } from "../hooks/useUrlState.ts";
import { useRefreshOnReturn } from "../hooks/useRefreshOnReturn.ts";
import { loadTicks, saveTicks } from "../ticks.ts";

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function formatItem(item: GroceryItem): string {
  if (item.quantity === undefined) return item.name;
  const unit = item.unit ? ` ${item.unit}` : "";
  // `have` means the pantry has some, and the quantity is what's still needed.
  const short = item.have === undefined ? "" : ` more, have ${item.have}${unit}`;
  return `${item.name} (${item.quantity}${unit}${short})`;
}

function itemKey(item: GroceryItem): string {
  return item.name;
}

function priceDetail(line: PricedGroceryItem): string {
  const parts: string[] = [];
  if (line.packs !== undefined && line.price !== undefined) parts.push(`${line.packs} × $${line.price.toFixed(2)}`);
  if (line.kg !== undefined && line.price !== undefined) parts.push(`${line.kg} kg × $${line.price.toFixed(2)}/kg`);
  if (line.cost === undefined && line.price !== undefined) {
    parts.push(`$${line.price.toFixed(2)}${line.sold_by === "kg" ? "/kg" : ""}`);
  }
  if (line.regular_price !== undefined) parts.push(`usually $${line.regular_price.toFixed(2)}`);
  if (line.card_required) parts.push("with card");
  if (line.multi_buy) parts.push(line.multi_buy);
  if (line.note) parts.push(line.note);
  if (line.price_as_of) {
    parts.push(`price from ${new Date(line.price_as_of).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`);
  }
  return parts.filter(Boolean).join(" · ");
}

function toClipboardText(items: GroceryItem[], groupByCategory: boolean): string {
  if (items.length === 0) return "";

  if (!groupByCategory) {
    return items.map(formatItem).join("\n");
  }

  const groups = new Map<string, GroceryItem[]>();
  for (const item of items) {
    const cat = item.category ?? "Uncategorized";
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat)!.push(item);
  }

  return [...groups.entries()]
    .map(([cat, catItems]) => `${cat}\n${catItems.map(formatItem).join("\n")}`)
    .join("\n\n");
}

export function GroceryList({ onAuthError }: { onAuthError: (err: unknown) => void }) {
  const today = localDateStr(new Date());
  const weekEnd = localDateStr(addDays(new Date(), 6));

  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(weekEnd);
  const [groupByCategory, setGroupByCategory] = useState(true);
  const [includeKeepInStock, setIncludeKeepInStock] = useState(true);
  const [items, setItems] = useState<GroceryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [ticks, setTicks] = useState(() => loadTicks());
  const [marking, setMarking] = useState(false);
  const [keepConnected, setKeepConnected] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportUrl, setExportUrl] = useState<string | null>(null);

  // Prices load separately: they're live lookups and shouldn't hold up the list.
  const [pricing, setPricing] = useState<GroceryPricing | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [pricingBusy, setPricingBusy] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const latestPricing = useRef(0);
  const latestList = useRef(0);

  useEffect(() => saveTicks(ticks), [ticks]);
  // Ticks for items outside this date range are kept, but don't count here.
  const selected = new Set(items.map(itemKey).filter((key) => key in ticks));

  // A quiet load refreshes what's on screen and leaves it alone if that fails.
  const loadPrices = useCallback(async (quiet = false) => {
    const request = ++latestPricing.current;
    setPricingBusy(true);
    setPriceError(null);
    try {
      const result = await priceGroceryList(from, to, includeKeepInStock);
      if (request === latestPricing.current) setPricing(result);
    } catch (err) {
      if (request !== latestPricing.current) return;
      onAuthError(err);
      if (quiet) return;
      setPricing(null);
      setPriceError(err instanceof Error ? err.message : "Failed to load prices");
    } finally {
      if (request === latestPricing.current) setPricingBusy(false);
    }
  }, [from, to, includeKeepInStock, onAuthError]);

  useEffect(() => {
    getGoogleIntegrationStatus()
      .then(s => setKeepConnected(s.connected))
      .catch(err => {
        if (err instanceof AuthError) onAuthError(err);
        // Non-auth errors: silently hide the Keep button
      });
  }, []);

  const load = useCallback(async (quiet = false) => {
    const request = ++latestList.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
      setExportUrl(null);
      setPicking(null);
      setPricing(null);
    }
    try {
      const next = await getGroceryList(from, to, includeKeepInStock);
      if (request !== latestList.current) return;
      setItems(next);
      setError(null);
    } catch (err) {
      if (request !== latestList.current) return;
      onAuthError(err);
      if (!quiet) setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      // A quiet load may have overtaken one that was showing the spinner.
      if (request === latestList.current) setLoading(false);
    }
  }, [from, to, includeKeepInStock, onAuthError]);

  useEffect(() => {
    void load();
    void loadPrices();
  }, [load, loadPrices]);

  useRefreshOnReturn(() => {
    void load(true);
    void loadPrices(true);
  });

  async function copyToClipboard() {
    try {
      await navigator.clipboard.writeText(toClipboardText(items, groupByCategory));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable
    }
  }

  async function exportToKeep() {
    setExporting(true);
    setError(null);
    setExportUrl(null);
    try {
      const result = await exportGroceryListToKeep({ date_from: from, date_to: to });
      setExportUrl(result.url ?? null);
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Export to Keep failed");
    } finally {
      setExporting(false);
    }
  }

  function toggleItem(key: string) {
    setTicks(prev => {
      const next = { ...prev };
      if (key in next) delete next[key];
      else next[key] = Date.now();
      return next;
    });
  }

  function untick(keys: string[]) {
    setTicks(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => !keys.includes(key))));
  }

  function toggleSelectAll() {
    const keys = items.map(itemKey);
    if (selected.size === keys.length) untick(keys);
    else setTicks(prev => ({ ...prev, ...Object.fromEntries(keys.map(key => [key, Date.now()])) }));
  }

  async function markAsBought() {
    const toBuy = items.filter(i => selected.has(itemKey(i)));
    if (toBuy.length === 0) return;
    setMarking(true);
    setError(null);
    try {
      await bulkUpdatePantry(
        toBuy.map(i => ({
          name: i.name,
          ...(i.category != null ? { category: i.category } : {}),
          // A shortfall is bought on top of what's already there.
          ...(i.quantity !== undefined ? { quantity: i.quantity + (i.have ?? 0) } : {}),
          ...(i.unit !== undefined ? { unit: i.unit } : {}),
          in_stock: true,
        })),
      );
      untick(toBuy.map(itemKey));
      await load();
      void loadPrices();
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Failed to update pantry");
    } finally {
      setMarking(false);
    }
  }

  function renderItem(item: GroceryItem) {
    const key = itemKey(item);
    const line = pricing?.items.find((i) => i.name === item.name);
    return (
      <li key={key} class={`grocery-item${selected.has(key) ? " grocery-item--selected" : ""}`}>
        <input
          type="checkbox"
          class="grocery-item-check"
          checked={selected.has(key)}
          onChange={() => toggleItem(key)}
        />
        <div class="grocery-item-main">
          <span>
            {formatItem(item)}
            {line?.regular_price !== undefined && <span class="price-badge">Special</span>}
          </span>
          {line?.product && (
            <span class="grocery-price-note">
              <a href={line.product.url} target="_blank" rel="noopener noreferrer" class="keep-link">
                {line.product.label}
              </a>
              {priceDetail(line) && ` · ${priceDetail(line)}`}
            </span>
          )}
        </div>
        {line?.cost !== undefined && <span class="grocery-item-cost">${line.cost.toFixed(2)}</span>}
        {line && (
          <button
            type="button"
            class="grocery-product-btn"
            aria-expanded={picking === key}
            onClick={() => setPicking(picking === key ? null : key)}
          >
            {picking === key ? "Close" : line.product ? "Change" : "Add price"}
          </button>
        )}
        {picking === key && (
          <ProductPicker
            ingredient={item.name}
            linked={line?.product !== undefined}
            onChanged={() => void loadPrices()}
            onClose={() => setPicking(null)}
            onAuthError={onAuthError}
          />
        )}
      </li>
    );
  }

  function renderList() {
    if (items.length === 0) {
      return <p class="grocery-empty">No missing ingredients for this period.</p>;
    }

    const allSelected = selected.size === items.length;

    const list = groupByCategory ? (() => {
      const groups = new Map<string, GroceryItem[]>();
      for (const item of items) {
        const cat = item.category ?? "Uncategorized";
        if (!groups.has(cat)) groups.set(cat, []);
        groups.get(cat)!.push(item);
      }
      return (
        <>
          {[...groups.entries()].map(([cat, catItems]) => (
            <div key={cat} class="grocery-category">
              <h3 class="grocery-category-name">{cat}</h3>
              <ul class="grocery-list">{catItems.map(renderItem)}</ul>
            </div>
          ))}
        </>
      );
    })() : (
      <ul class="grocery-list">{items.map(renderItem)}</ul>
    );

    return (
      <>
        <div class="grocery-selection-bar">
          <label class="grocery-select-all">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleSelectAll}
            />
            {allSelected ? "Deselect all" : "Select all"}
          </label>
          {selected.size > 0 && (
            <button
              class="btn-primary grocery-mark-btn"
              onClick={() => void markAsBought()}
              disabled={marking}
            >
              {marking ? "Updating…" : `Mark as bought (${selected.size})`}
            </button>
          )}
        </div>
        {list}
        {pricing && (
          <div class="grocery-total">
            <span>
              Estimated total
              <span class="grocery-price-note">
                {pricing.priced} of {pricing.items.length} items priced
                {pricing.store ? ` at ${pricing.store}` : ""}
                {pricingBusy ? " · updating…" : ""}
              </span>
            </span>
            <strong>${pricing.total.toFixed(2)}</strong>
          </div>
        )}
        {!pricing && pricingBusy && <p class="grocery-price-note">Loading prices…</p>}
        {priceError && (
          <p class="grocery-price-note">
            {priceError.includes("store selected")
              ? "Choose a store under Integrations to see prices."
              : `Prices unavailable: ${priceError}`}
          </p>
        )}
      </>
    );
  }

  return (
    <div class="grocery-view">
      <div class="grocery-toolbar">
        <label class="grocery-date-label">
          From
          <input
            type="date"
            class="grocery-date-input"
            value={from}
            onInput={e => setFrom((e.target as HTMLInputElement).value)}
          />
        </label>
        <label class="grocery-date-label">
          To
          <input
            type="date"
            class="grocery-date-input"
            value={to}
            onInput={e => setTo((e.target as HTMLInputElement).value)}
          />
        </label>
        <label class="grocery-group-toggle">
          <input
            type="checkbox"
            checked={groupByCategory}
            onChange={e => setGroupByCategory((e.target as HTMLInputElement).checked)}
          />
          Group by category
        </label>
        <label class="grocery-group-toggle">
          <input
            type="checkbox"
            checked={includeKeepInStock}
            onChange={e => setIncludeKeepInStock((e.target as HTMLInputElement).checked)}
          />
          Include keep-in-stock items
        </label>
        <button
          class="btn-primary grocery-copy-btn"
          onClick={() => void copyToClipboard()}
          disabled={items.length === 0}
        >
          {copied ? "Copied!" : "Copy grocery list"}
        </button>
        {keepConnected && (
          <button
            class="btn-secondary grocery-keep-btn"
            onClick={() => void exportToKeep()}
            disabled={items.length === 0 || exporting}
          >
            {exporting ? "Exporting…" : "Export to Keep"}
          </button>
        )}
      </div>

      {exportUrl && (
        <p class="grocery-keep-result">
          Exported!{" "}
          <a href={exportUrl} target="_blank" rel="noopener noreferrer" class="keep-link">
            Open in Google Keep ↗
          </a>
        </p>
      )}

      {loading && <div class="loading">Loading…</div>}
      {error && <p class="inline-error">{error}</p>}
      {!loading && !error && renderList()}
    </div>
  );
}
