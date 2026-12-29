import { useState, useEffect } from "preact/hooks";
import { getAccessToken, startLogin, handleCallback, clearTokens } from "./auth.ts";
import { AuthError } from "./api.ts";
import { Pantry } from "./views/Pantry.tsx";
import { MealPlan } from "./views/MealPlan.tsx";
import { GroceryList } from "./views/GroceryList.tsx";
import { MealHistory } from "./views/MealHistory.tsx";
import { Nutrition } from "./views/Nutrition.tsx";
import { Targets } from "./views/Targets.tsx";
import { Integrations } from "./views/Integrations.tsx";
import { parseUrl, pushUrl, replaceUrl, rememberTab, type Tab, type Filter, type UrlState } from "./hooks/useUrlState.ts";

const DEV_TOKEN = import.meta.env.VITE_DEV_TOKEN as string | undefined;

const TABS: { id: Tab; label: string }[] = [
  { id: "pantry", label: "Pantry" },
  { id: "meals", label: "Meal Plan" },
  { id: "grocery", label: "Grocery List" },
  { id: "history", label: "History" },
  { id: "nutrition", label: "Nutrition" },
  { id: "targets", label: "Targets" },
  { id: "integrations", label: "Integrations" },
];

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null); // null = loading
  const [callbackError, setCallbackError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>(() => parseUrl().tab);
  const [initialFilter, setInitialFilter] = useState<Filter>(() => parseUrl().filter);
  const [initialSearch, setInitialSearch] = useState<string>(() => parseUrl().search);
  const [initialCategory, setInitialCategory] = useState<string | undefined>(() => parseUrl().category);
  const [initialFrom, setInitialFrom] = useState<string | undefined>(() => parseUrl().from);
  const [initialTo, setInitialTo] = useState<string | undefined>(() => parseUrl().to);
  const [viewKey, setViewKey] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false); // only used on narrow screens

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  useEffect(() => rememberTab(tab), [tab]);

  useEffect(() => {
    // Name the tab in the URL, so going back to this entry returns to it even after
    // the remembered tab has changed. The callback does this once it has used its code.
    if (location.pathname === "/") replaceUrl(parseUrl());

    // Dev token bypasses OAuth entirely — no GitHub login required
    if (DEV_TOKEN) {
      setAuthed(true);
      return;
    }

    const params = new URLSearchParams(location.search);

    if (location.pathname === "/callback") {
      handleCallback(params)
        .then(() => {
          replaceUrl(parseUrl());
          setAuthed(true);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : "Auth failed";
          setCallbackError(msg);
          setAuthed(false);
        });
      return;
    }

    setAuthed(!!getAccessToken());
  }, []);

  useEffect(() => {
    function onPop(e: PopStateEvent) {
      const s = (e.state as UrlState | null) ?? parseUrl();
      setTab(s.tab);
      setInitialFilter(s.filter);
      setInitialSearch(s.search);
      setInitialCategory(s.category);
      setInitialFrom(s.from);
      setInitialTo(s.to);
      setViewKey(k => k + 1);
      setMenuOpen(false);
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function switchTab(t: Tab) {
    setTab(t);
    setMenuOpen(false);
    pushUrl({
      tab: t,
      filter: t === "pantry" ? initialFilter : "all",
      search: t === "pantry" ? initialSearch : "",
      category: t === "pantry" ? initialCategory : undefined,
      from: t === "meals" ? initialFrom : undefined,
      to: t === "meals" ? initialTo : undefined,
    });
  }

  function onAuthError(err: unknown) {
    if (err instanceof AuthError) {
      clearTokens();
      setAuthed(false);
    }
  }

  if (authed === null) return <div class="loading">Loading…</div>;

  if (!authed) {
    return (
      <div class="login-screen">
        <h2>Grocery Store</h2>
        {callbackError && <p class="error-banner">{callbackError}</p>}
        <div class="login-options">
          <button class="login-btn login-btn--github" onClick={() => startLogin("github")}>
            Sign in with GitHub
          </button>
          <button class="login-btn login-btn--google" onClick={() => startLogin("google")}>
            Sign in with Google
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <header class="app-header">
        <h1>Grocery Store</h1>
        <span class="current-tab">{TABS.find(t => t.id === tab)?.label}</span>
        <button
          type="button"
          class="menu-toggle"
          aria-label="Menu"
          aria-expanded={menuOpen}
          aria-controls="app-menu"
          onClick={() => setMenuOpen(o => !o)}
        >
          {menuOpen ? "✕" : "☰"}
        </button>
        <div id="app-menu" class={`app-menu${menuOpen ? " open" : ""}`}>
          <nav class="tab-bar">
            {TABS.map(t => (
              <button
                key={t.id}
                class={tab === t.id ? "active" : ""}
                aria-current={tab === t.id ? "page" : undefined}
                onClick={() => switchTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <div class="spacer" />
          {!DEV_TOKEN && (
            <button
              class="sign-out-btn"
              onClick={() => {
                setMenuOpen(false);
                clearTokens();
                setAuthed(false);
              }}
            >
              Sign out
            </button>
          )}
        </div>
        {menuOpen && <div class="menu-backdrop" onClick={() => setMenuOpen(false)} />}
      </header>
      <main class="app-main">
        {tab === "pantry" && (
          <Pantry
            key={viewKey}
            initialFilter={initialFilter}
            initialSearch={initialSearch}
            initialCategory={initialCategory}
            onAuthError={onAuthError}
          />
        )}
        {tab === "meals" && (
          <MealPlan
            key={viewKey}
            initialFrom={initialFrom}
            initialTo={initialTo}
            onAuthError={onAuthError}
          />
        )}
        {tab === "grocery" && (
          <GroceryList key={viewKey} onAuthError={onAuthError} />
        )}
        {tab === "history" && (
          <MealHistory key={viewKey} onAuthError={onAuthError} />
        )}
        {tab === "nutrition" && (
          <Nutrition key={viewKey} onAuthError={onAuthError} />
        )}
        {tab === "targets" && (
          <Targets key={viewKey} onAuthError={onAuthError} />
        )}
        {tab === "integrations" && (
          <Integrations key={viewKey} onAuthError={onAuthError} />
        )}
      </main>
    </>
  );
}
