import { useState, useEffect, useRef } from "preact/hooks";
import {
  linkIngredientProduct,
  searchSupermarketProducts,
  unlinkIngredientProduct,
  type SupermarketProduct,
} from "../api.ts";

interface Props {
  ingredient: string;
  linked: boolean;
  onChanged: () => void;
  // What choosing a result does; linking it to the ingredient by default.
  onPick?: (productId: string) => Promise<unknown>;
  onClose: () => void;
  onAuthError: (err: unknown) => void;
}

// Chooses which supermarket product an ingredient is bought as.
export function ProductPicker({ ingredient, linked, onChanged, onPick, onClose, onAuthError }: Props) {
  const [query, setQuery] = useState(ingredient);
  const [products, setProducts] = useState<SupermarketProduct[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    void search(ingredient);
  }, []);

  function report(err: unknown, fallback: string) {
    onAuthError(err);
    setError(err instanceof Error ? err.message : fallback);
  }

  async function search(text: string) {
    if (!text.trim()) return;
    const request = ++latest.current;
    setBusy(true);
    setError(null);
    try {
      const result = await searchSupermarketProducts(text);
      if (request === latest.current) setProducts(result.products);
    } catch (err) {
      if (request === latest.current) report(err, "Search failed");
    } finally {
      if (request === latest.current) setBusy(false);
    }
  }

  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
      onClose();
    } catch (err) {
      report(err, "Failed to save");
      setBusy(false);
    }
  }

  return (
    <div class="product-picker">
      <form
        class="product-picker-search"
        onSubmit={(e) => {
          e.preventDefault();
          void search(query);
        }}
      >
        <input
          type="search"
          value={query}
          aria-label={`Search products for ${ingredient}`}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="btn-secondary">
          Search
        </button>
        {linked && (
          <button
            type="button"
            class="btn-secondary"
            disabled={busy}
            onClick={() => void change(() => unlinkIngredientProduct(ingredient))}
          >
            Remove product
          </button>
        )}
      </form>
      {error && <p class="inline-error">{error}</p>}
      {busy && <p class="grocery-price-note">Working…</p>}
      {!busy && products?.length === 0 && <p class="grocery-price-note">No products found.</p>}
      {!busy && products && products.length > 0 && (
        <ul class="product-picker-results">
          {products.map((p) => (
            <li key={p.product_id}>
              <button
                type="button"
                onClick={() => void change(() => (onPick ?? ((id) => linkIngredientProduct(ingredient, id)))(p.product_id))}
              >
                <span>{[p.brand, p.name, p.size].filter(Boolean).join(" ")}</span>
                <span class="product-picker-price">
                  {p.price !== undefined ? `$${p.price.toFixed(2)}${p.sold_by === "kg" ? "/kg" : ""}` : ""}
                  {p.regular_price !== undefined && <span class="price-badge">Special</span>}
                </span>
              </button>
              <a
                href={p.url}
                target="_blank"
                rel="noopener noreferrer"
                class="keep-link product-picker-view"
                aria-label={`View ${p.name ?? "product"} on the supermarket website`}
              >
                View ↗
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
