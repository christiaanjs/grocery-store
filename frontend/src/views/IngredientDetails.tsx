import { useState, useEffect, useCallback } from "preact/hooks";
import {
  getIngredient,
  importProductNutrition,
  mergeIngredientNames,
  unmergeIngredientNames,
  type IngredientDetail,
} from "../api.ts";
import { ProductPicker } from "./ProductPicker.tsx";
import { NutritionForm } from "./NutritionForm.tsx";

const NUTRIENTS = [
  ["calories", "Calories", ""],
  ["protein_g", "Protein", "g"],
  ["carbs_g", "Carbs", "g"],
  ["fat_g", "Fat", "g"],
  ["saturated_fat_g", "Sat fat", "g"],
  ["fiber_g", "Fiber", "g"],
  ["sodium_mg", "Sodium", "mg"],
] as const;

interface Props {
  name: string;
  onAuthError: (err: unknown) => void;
}

// A pantry item's nutrition, linked supermarket product and other names.
export function IngredientDetails({ name, onAuthError }: Props) {
  const [detail, setDetail] = useState<IngredientDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<"manual" | "copy" | null>(null);
  const [alias, setAlias] = useState("");

  const report = useCallback(
    (err: unknown) => {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Something went wrong");
    },
    [onAuthError],
  );

  const load = useCallback(async () => {
    try {
      setDetail(await getIngredient(name));
    } catch (err) {
      report(err);
    }
  }, [name, report]);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  }

  if (!detail) {
    return error ? <p class="inline-error">{error}</p> : <p class="loading">Loading…</p>;
  }

  const { nutrition, product } = detail;
  const canImport = product?.has_nutrition !== false;
  const offerImport = product !== null && canImport && nutrition?.source_ref !== product.product_id;

  return (
    <div class="ingredient-details">
      {error && <p class="inline-error">{error}</p>}

      <section>
        <h4>Price</h4>
        {product ? (
          <p>
            <a href={product.url} target="_blank" rel="noopener noreferrer" class="keep-link">
              {product.label}
            </a>
            {product.price !== undefined && (
              <strong>
                {" "}
                ${product.price.toFixed(2)}
                {product.sold_by === "kg" ? "/kg" : ""}
              </strong>
            )}
            {product.regular_price !== undefined && <span class="price-badge">Special</span>}
            <span class="grocery-price-note">
              {[
                product.regular_price !== undefined && `usually $${product.regular_price.toFixed(2)}`,
                product.card_required && "with card",
                product.multi_buy,
                product.store,
                detail.price_note,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </p>
        ) : (
          <p class="grocery-price-note">No product linked.</p>
        )}
        <button type="button" class="grocery-product-btn" aria-expanded={picking} onClick={() => setPicking(!picking)}>
          {picking ? "Close" : product ? "Change product" : "Link a product"}
        </button>
        {picking && (
          <ProductPicker
            ingredient={detail.name}
            linked={product !== null}
            onChanged={() => void load()}
            onClose={() => setPicking(false)}
            onAuthError={onAuthError}
          />
        )}
      </section>

      <section>
        <h4>Nutrition</h4>
        {nutrition ? (
          <>
            <p class="grocery-price-note">
              Per {nutrition.serving_size} {nutrition.serving_unit} ·{" "}
              {nutrition.portion_size ? `usual serving ${nutrition.portion_size} ${nutrition.portion_unit} · ` : ""}
              {nutrition.source_label ? `from ${nutrition.source_label}` : "entered manually"}
            </p>
            <dl class="ingredient-nutrients">
              {NUTRIENTS.map(([field, label, unit]) => (
                <div key={field}>
                  <dt>{label}</dt>
                  <dd>{nutrition[field] === null ? "—" : `${nutrition[field]}${unit}`}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <p class="grocery-price-note">
            No nutrition saved.
            {product && !canImport
              ? " The linked product doesn't list any, so enter it or copy it from a similar product."
              : " Linking a product adds it when the product lists it."}
          </p>
        )}
        {editing === "manual" ? (
          <NutritionForm
            name={detail.name}
            current={nutrition}
            onSaved={() => {
              setEditing(null);
              void load();
            }}
            onCancel={() => setEditing(null)}
            onAuthError={onAuthError}
          />
        ) : (
          <div class="nutrition-inline-actions">
            {offerImport && (
              <button
                type="button"
                class="grocery-product-btn"
                disabled={busy}
                onClick={() => void change(() => importProductNutrition(detail.name, product.product_id))}
              >
                {nutrition ? "Replace with the linked product's nutrition" : "Get nutrition from the linked product"}
              </button>
            )}
            <button type="button" class="grocery-product-btn" onClick={() => setEditing("manual")}>
              {nutrition ? "Edit nutrition" : "Enter nutrition"}
            </button>
            <button
              type="button"
              class="grocery-product-btn"
              aria-expanded={editing === "copy"}
              onClick={() => setEditing(editing === "copy" ? null : "copy")}
            >
              {editing === "copy" ? "Close" : "Copy from another product"}
            </button>
          </div>
        )}
        {editing === "copy" && (
          <>
            <p class="grocery-price-note">
              Choose a product to copy its nutrition. {product ? "Your linked product stays as it is." : ""}
            </p>
            <ProductPicker
              ingredient={detail.name}
              linked={false}
              onPick={(id) => importProductNutrition(detail.name, id)}
              onChanged={() => void load()}
              onClose={() => setEditing(null)}
              onAuthError={onAuthError}
            />
          </>
        )}
      </section>

      <section>
        <h4>Also known as</h4>
        <ul class="ingredient-aliases">
          {detail.aliases.map((other) => (
            <li key={other}>
              {other}
              <button
                type="button"
                aria-label={`Separate ${other}`}
                disabled={busy}
                onClick={() => void change(() => unmergeIngredientNames([other]))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        <form
          class="ingredient-alias-form"
          onSubmit={(e) => {
            e.preventDefault();
            const other = alias.trim();
            if (!other) return;
            void change(async () => {
              await mergeIngredientNames(detail.name, [other]);
              setAlias("");
            });
          }}
        >
          <input
            type="text"
            value={alias}
            aria-label={`Another name for ${detail.name}`}
            placeholder="Another name for this"
            onInput={(e) => setAlias((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="grocery-product-btn" disabled={busy || !alias.trim()}>
            Add
          </button>
        </form>
      </section>
    </div>
  );
}
