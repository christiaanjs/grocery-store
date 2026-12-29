import { Fragment } from "preact";
import { useState, useEffect, useRef } from "preact/hooks";
import { listPantryItems, updatePantryItem, markItemsOut, deletePantryItem, renamePantryItem, type PantryItem } from "../api.ts";
import { IngredientDetails } from "./IngredientDetails.tsx";
import { replaceUrl, type Filter } from "../hooks/useUrlState.ts";
import { useRefreshOnReturn } from "../hooks/useRefreshOnReturn.ts";

const DESKTOP_PAGE_SIZE = 25;
const MOBILE_PAGE_SIZE = 10;
const MOBILE_BREAKPOINT = 640;

function usePageSize(): number {
  const [size, setSize] = useState(() =>
    typeof window !== "undefined" && window.innerWidth <= MOBILE_BREAKPOINT
      ? MOBILE_PAGE_SIZE
      : DESKTOP_PAGE_SIZE,
  );
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
    const handler = (e: MediaQueryListEvent) =>
      setSize(e.matches ? MOBILE_PAGE_SIZE : DESKTOP_PAGE_SIZE);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);
  return size;
}

interface EditState {
  name: string;
  category: string;
  quantity: string;
  unit: string;
  keep_in_stock: boolean;
}

interface Props {
  onAuthError: (err: unknown) => void;
  initialFilter?: Filter;
  initialSearch?: string;
  initialCategory?: string;
}

export function Pantry({ onAuthError, initialFilter, initialSearch, initialCategory }: Props) {
  const pageSize = usePageSize();
  const [items, setItems] = useState<PantryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>(initialFilter ?? "all");
  const [search, setSearch] = useState(initialSearch ?? "");
  const [categoryFilter, setCategoryFilter] = useState<Set<string>>(
    initialCategory ? new Set(initialCategory.split(",").filter(Boolean)) : new Set()
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editState, setEditState] = useState<EditState>({ name: "", category: "", quantity: "", unit: "", keep_in_stock: false });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addingNew, setAddingNew] = useState(false);
  const [newItem, setNewItem] = useState<EditState>({ name: "", category: "", quantity: "", unit: "", keep_in_stock: false });
  const [page, setPage] = useState(1);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const categoryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!categoryOpen) return;
    function onDocClick(e: MouseEvent) {
      if (categoryRef.current && !categoryRef.current.contains(e.target as Node)) {
        setCategoryOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [categoryOpen]);

  const latestLoad = useRef(0);

  // A quiet load keeps the page and what's on screen, even if it fails.
  async function load(quiet = false) {
    const request = ++latestLoad.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const opts: { in_stock?: boolean } = {};
      if (filter === "in_stock") opts.in_stock = true;
      if (filter === "out_of_stock") opts.in_stock = false;
      const data = await listPantryItems(opts);
      if (request !== latestLoad.current) return;
      setItems(data);
      if (!quiet) setPage(1);
    } catch (err) {
      if (request !== latestLoad.current) return;
      onAuthError(err);
      if (!quiet) setError(err instanceof Error ? err.message : "Failed to load pantry");
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [filter]);
  useRefreshOnReturn(() => void load(true));

  useEffect(() => {
    replaceUrl({ tab: "pantry", filter, search, category: categoryFilter.size ? [...categoryFilter].join(",") : undefined, from: undefined, to: undefined });
    setPage(1);
  }, [filter, search, categoryFilter]);

  function startEdit(item: PantryItem) {
    setEditingId(item.id);
    setEditState({
      name: item.name,
      category: item.category ?? "",
      quantity: item.quantity != null ? String(item.quantity) : "",
      unit: item.unit ?? "",
      keep_in_stock: item.keep_in_stock === 1,
    });
  }

  async function saveEdit(item: PantryItem) {
    const newName = editState.name.trim() || item.name;
    if ( items.some(i => i.id !== item.id && i.name.toLowerCase() === newName.toLowerCase())) {
      setError(`An item named "${newName}" already exists`);
      return;
    }
    try {
      // Renaming first keeps the item's nutrition and linked product with it.
      if (newName !== item.name) await renamePantryItem(item.name, newName);
      const updated = await updatePantryItem({
        name: newName,
        category: editState.category || undefined,
        quantity: editState.quantity ? Number(editState.quantity) : undefined,
        unit: editState.unit || undefined,
        in_stock: item.in_stock === 1,
        keep_in_stock: editState.keep_in_stock,
      });
      setItems(prev => prev.filter(i => i.id !== item.id).concat(updated));
      setEditingId(null);
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  async function deleteItem(item: PantryItem) {
    try {
      await deletePantryItem(item.name);
      setItems(prev => prev.filter(i => i.id !== item.id));
      setSelected(prev => { const next = new Set(prev); next.delete(item.id); return next; });
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  async function toggleStock(item: PantryItem) {
    try {
      const updated = await updatePantryItem({
        name: item.name,
        category: item.category ?? undefined,
        quantity: item.quantity ?? undefined,
        unit: item.unit ?? undefined,
        in_stock: item.in_stock === 0,
      });
      setItems(prev => prev.map(i => i.id === item.id ? updated : i));
    } catch (err) {
      onAuthError(err);
    }
  }

  async function toggleKeepInStock(item: PantryItem) {
    try {
      const updated = await updatePantryItem({
        name: item.name,
        category: item.category ?? undefined,
        quantity: item.quantity ?? undefined,
        unit: item.unit ?? undefined,
        in_stock: item.in_stock === 1,
        keep_in_stock: item.keep_in_stock === 0,
      });
      setItems(prev => prev.map(i => i.id === item.id ? updated : i));
    } catch (err) {
      onAuthError(err);
    }
  }

  async function markSelectedOut() {
    const names = items.filter(i => selected.has(i.id)).map(i => i.name);
    if (!names.length) return;
    try {
      await markItemsOut(names);
      setItems(prev => prev.map(i => selected.has(i.id) ? { ...i, in_stock: 0 } : i));
      setSelected(new Set());
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Mark out failed");
    }
  }

  async function saveNewItem() {
    const name = newItem.name.trim();
    if (!name) return;
    if (items.some(i => i.name.toLowerCase() === name.toLowerCase())) {
      setError(`An item named "${name}" already exists`);
      return;
    }
    try {
      const created = await updatePantryItem({
        name,
        category: newItem.category || undefined,
        quantity: newItem.quantity ? Number(newItem.quantity) : undefined,
        unit: newItem.unit || undefined,
        in_stock: true,
        keep_in_stock: newItem.keep_in_stock,
      });
      setItems(prev => [...prev, created]);
      setAddingNew(false);
      setNewItem({ name: "", category: "", quantity: "", unit: "", keep_in_stock: false });
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Add item failed");
    }
  }

  const visible = items.filter(item => {
    if (search && !item.name.toLowerCase().includes(search.toLowerCase())) return false;
    if (categoryFilter.size && !categoryFilter.has(item.category ?? "")) return false;
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = visible.slice((safePage - 1) * pageSize, safePage * pageSize);

  const grouped = paged.reduce<Record<string, PantryItem[]>>((acc, item) => {
    const cat = item.category ?? "Uncategorized";
    (acc[cat] ??= []).push(item);
    return acc;
  }, {});

  const categories = Object.keys(grouped).sort();

  const allCategories = Array.from(
    new Set(items.map(i => i.category).filter((c): c is string => !!c))
  ).sort();

  return (
    <div>
      <div class="pantry-toolbar">
        <input
          type="text"
          placeholder="Search items…"
          value={search}
          onInput={e => setSearch((e.target as HTMLInputElement).value)}
        />
        {(["all", "in_stock", "out_of_stock"] as Filter[]).map(f => (
          <button
            key={f}
            class={`filter-btn${filter === f ? " active" : ""}`}
            onClick={() => setFilter(f)}
          >
            {f === "all" ? "All" : f === "in_stock" ? "In stock" : "Out of stock"}
          </button>
        ))}
        {allCategories.length > 0 && (
          <div class="category-filter" ref={categoryRef}>
            <button
              class={`filter-btn${categoryFilter.size > 0 ? " active" : ""}`}
              onClick={() => setCategoryOpen(o => !o)}
            >
              {categoryFilter.size === 0
                ? "Categories ▾"
                : `Categories (${categoryFilter.size}) ▾`}
            </button>
            {categoryOpen && (
              <div class="category-popover">
                {allCategories.map(c => (
                  <label key={c} class="category-option">
                    <input
                      type="checkbox"
                      checked={categoryFilter.has(c)}
                      onChange={() => {
                        setCategoryFilter(prev => {
                          const next = new Set(prev);
                          if (next.has(c)) next.delete(c);
                          else next.add(c);
                          return next;
                        });
                      }}
                    />
                    {c}
                  </label>
                ))}
                {categoryFilter.size > 0 && (
                  <button class="category-clear" onClick={() => setCategoryFilter(new Set())}>
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        <button class="add-item-btn" onClick={() => setAddingNew(true)}>+ Add item</button>
      </div>

      {error && <p class="inline-error">{error}</p>}
      {loading && <p class="loading">Loading…</p>}

      {!loading && (
        <>
        <datalist id="category-options">
          {allCategories.map(c => <option key={c} value={c} />)}
        </datalist>
        <table class="pantry-table">
          <thead>
            <tr>
              <th style="width:32px" />
              <th>Name</th>
              <th>Category</th>
              <th>Quantity</th>
              <th>Unit</th>
              <th>In stock</th>
              <th>Keep stocked</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {addingNew && (
              <tr>
                <td />
                <td class="edit-row"><input type="text" placeholder="Name*" value={newItem.name} onInput={e => setNewItem(s => ({ ...s, name: (e.target as HTMLInputElement).value }))} /></td>
                <td class="edit-row"><input type="text" list="category-options" placeholder="Category" value={newItem.category} onInput={e => setNewItem(s => ({ ...s, category: (e.target as HTMLInputElement).value }))} /></td>
                <td class="edit-row"><input type="text" placeholder="Qty" value={newItem.quantity} onInput={e => setNewItem(s => ({ ...s, quantity: (e.target as HTMLInputElement).value }))} /></td>
                <td class="edit-row"><input type="text" placeholder="Unit" value={newItem.unit} onInput={e => setNewItem(s => ({ ...s, unit: (e.target as HTMLInputElement).value }))} /></td>
                <td />
                <td><input type="checkbox" checked={newItem.keep_in_stock} onChange={e => setNewItem(s => ({ ...s, keep_in_stock: (e.target as HTMLInputElement).checked }))} /></td>
                <td>
                  <div class="row-actions">
                    <button class="save-btn" onClick={() => void saveNewItem()}>Add</button>
                    <button onClick={() => setAddingNew(false)}>Cancel</button>
                  </div>
                </td>
              </tr>
            )}
            {categories.map(cat =>
              grouped[cat].map(item => (
                <Fragment key={item.id}>
                <tr class={item.in_stock === 0 ? "out-of-stock" : ""}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.has(item.id)}
                      onChange={() => {
                        const next = new Set(selected);
                        if (next.has(item.id)) next.delete(item.id);
                        else next.add(item.id);
                        setSelected(next);
                      }}
                    />
                  </td>
                  {editingId === item.id ? (
                    <>
                      <td class="edit-row"><input type="text" value={editState.name} onInput={e => setEditState(s => ({ ...s, name: (e.target as HTMLInputElement).value }))} /></td>
                      <td class="edit-row"><input type="text" list="category-options" value={editState.category} onInput={e => setEditState(s => ({ ...s, category: (e.target as HTMLInputElement).value }))} /></td>
                      <td class="edit-row"><input type="text" value={editState.quantity} onInput={e => setEditState(s => ({ ...s, quantity: (e.target as HTMLInputElement).value }))} /></td>
                      <td class="edit-row"><input type="text" value={editState.unit} onInput={e => setEditState(s => ({ ...s, unit: (e.target as HTMLInputElement).value }))} /></td>
                      <td />
                      <td><input type="checkbox" checked={editState.keep_in_stock} onChange={e => setEditState(s => ({ ...s, keep_in_stock: (e.target as HTMLInputElement).checked }))} /></td>
                      <td>
                        <div class="row-actions">
                          <button class="save-btn" onClick={() => void saveEdit(item)}>Save</button>
                          <button onClick={() => setEditingId(null)}>Cancel</button>
                          <button class="btn-danger" onClick={() => void deleteItem(item)}>Delete</button>
                        </div>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>
                        <button
                          type="button"
                          class="pantry-name-btn"
                          aria-expanded={detailsId === item.id}
                          onClick={() => setDetailsId(detailsId === item.id ? null : item.id)}
                        >
                          {item.name}
                        </button>
                      </td>
                      <td>{item.category ? <span class="category-badge">{item.category}</span> : null}</td>
                      <td>{item.quantity ?? "—"}</td>
                      <td>{item.unit ?? "—"}</td>
                      <td>
                        <input
                          class="stock-toggle"
                          type="checkbox"
                          checked={item.in_stock === 1}
                          onChange={() => void toggleStock(item)}
                        />
                      </td>
                      <td>
                        <input
                          class="stock-toggle"
                          type="checkbox"
                          checked={item.keep_in_stock === 1}
                          onChange={() => void toggleKeepInStock(item)}
                        />
                      </td>
                      <td>
                        <div class="row-actions">
                          <button
                            aria-expanded={detailsId === item.id}
                            onClick={() => setDetailsId(detailsId === item.id ? null : item.id)}
                          >
                            Details
                          </button>
                          <button onClick={() => startEdit(item)}>Edit</button>
                          <button class="btn-danger" onClick={() => void deleteItem(item)}>Delete</button>
                        </div>
                      </td>
                    </>
                  )}
                </tr>
                {detailsId === item.id && (
                  <tr class="ingredient-details-row">
                    <td colSpan={8}>
                      <IngredientDetails name={item.name} onAuthError={onAuthError} />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))
            )}

          </tbody>
        </table>
        {totalPages > 1 && (
          <div class="pagination">
            <button
              class="btn-secondary pagination-btn"
              disabled={safePage === 1}
              onClick={() => setPage(safePage - 1)}
            >← Prev</button>
            <span class="pagination-info">Page {safePage} of {totalPages} · {visible.length} items</span>
            <button
              class="btn-secondary pagination-btn"
              disabled={safePage === totalPages}
              onClick={() => setPage(safePage + 1)}
            >Next →</button>
          </div>
        )}
        </>
      )}

      {selected.size > 0 && (
        <div class="bulk-actions">
          <button class="mark-out-btn" onClick={() => void markSelectedOut()}>
            Mark {selected.size} out of stock
          </button>
        </div>
      )}
    </div>
  );
}
