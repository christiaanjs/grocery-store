import { useState, useEffect } from "preact/hooks";
import { listSupermarketStores, setSupermarketStore, type SupermarketStore } from "../api.ts";

// Picks the household's default store. Claude's supermarket tools use it automatically.
export function SupermarketStoreCard({ onAuthError }: { onAuthError: (err: unknown) => void }) {
  const [stores, setStores] = useState<SupermarketStore[]>([]);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void load();
  }, []);

  function report(err: unknown, fallback: string) {
    onAuthError(err);
    setError(err instanceof Error ? err.message : fallback);
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const result = await listSupermarketStores();
      setStores([...result.stores].sort((a, b) => a.name.localeCompare(b.name)));
      setSavedId(result.current_store_id);
      setSelectedId(result.current_store_id ?? "");
    } catch (err) {
      report(err, "Failed to load stores");
    } finally {
      setLoading(false);
    }
  }

  async function save(e: Event) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await setSupermarketStore(selectedId);
      setSavedId(selectedId);
      setFilter("");
    } catch (err) {
      report(err, "Failed to save store");
    } finally {
      setSaving(false);
    }
  }

  const saved = stores.find((s) => s.id === savedId);
  const words = filter.toLowerCase().split(/\s+/);
  const matches = stores.filter((s) => {
    const text = `${s.name} ${s.address ?? ""}`.toLowerCase();
    // Keep the current selection listed so the filter can't silently change it.
    return s.id === selectedId || words.every((word) => text.includes(word));
  });

  return (
    <div class="integration-card">
      <div class="integration-card-header">
        <div class="integration-icon integration-icon--store">NW</div>
        <div class="integration-info">
          <h3 class="integration-name">New World</h3>
          <p class="integration-description">
            The store used for product prices and nutrition searches.
          </p>
        </div>
        {!loading && (
          <span class={`status-badge status-badge--${savedId ? "connected" : "disconnected"}`}>
            {savedId ? "Store set" : "No store"}
          </span>
        )}
      </div>

      <div class="integration-card-body">
        {loading && <div class="loading">Loading stores…</div>}
        {error && <p class="inline-error">{error}</p>}
        {!loading && error && stores.length === 0 && (
          <div class="integration-actions">
            <button class="btn-secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}

        {!loading && stores.length > 0 && (
          <form onSubmit={(e) => void save(e)} class="manual-token-form">
            {saved && (
              <p class="integration-detail">
                Default store: <strong>{saved.name}</strong>
                {saved.address ? `, ${saved.address}` : ""}
              </p>
            )}
            <label class="manual-token-label">
              Find a store
              <input
                type="search"
                class="manual-token-input"
                value={filter}
                onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
                placeholder="Suburb, city or street"
              />
            </label>
            <label class="manual-token-label">
              Store
              <select
                class="manual-token-input"
                value={selectedId}
                onChange={(e) => setSelectedId((e.target as HTMLSelectElement).value)}
              >
                <option value="">Choose a store ({matches.length})</option>
                {matches.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <div class="integration-actions">
              <button
                type="submit"
                class="btn-primary"
                disabled={saving || !selectedId || selectedId === savedId}
              >
                {saving ? "Saving…" : "Save as default"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
