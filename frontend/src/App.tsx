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
import { parseUrl, pushUrl, type Tab, type Filter, type UrlState } from "./hooks/useUrlState.ts";

const DEV_TOKEN = import.meta.env.VITE_DEV_TOKEN as string | undefined;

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

  useEffect(() => {
    // Dev token bypasses OAuth entirely — no GitHub login required
    if (DEV_TOKEN) {
      setAuthed(true);
      return;
    }

    const params = new URLSearchParams(location.search);

    if (location.pathname === "/callback") {
      handleCallback(params)
        .then(() => {
          history.replaceState(null, "", "/meal-plan");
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
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function switchTab(t: Tab) {
    setTab(t);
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
        <nav class="tab-bar">
          <button class={tab === "pantry" ? "active" : ""} onClick={() => switchTab("pantry")}>
            Pantry
          </button>
          <button class={tab === "meals" ? "active" : ""} onClick={() => switchTab("meals")}>
            Meal Plan
          </button>
          <button class={tab === "grocery" ? "active" : ""} onClick={() => switchTab("grocery")}>
            Grocery List
          </button>
          <button class={tab === "history" ? "active" : ""} onClick={() => switchTab("history")}>
            History
          </button>
          <button class={tab === "nutrition" ? "active" : ""} onClick={() => switchTab("nutrition")}>
            Nutrition
          </button>
          <button class={tab === "targets" ? "active" : ""} onClick={() => switchTab("targets")}>
            Targets
          </button>
          <button
            class={tab === "integrations" ? "active" : ""}
            onClick={() => switchTab("integrations")}
          >
            Integrations
          </button>
        </nav>
        <div class="spacer" />
        {!DEV_TOKEN && (
          <button
            class="sign-out-btn"
            onClick={() => {
              clearTokens();
              setAuthed(false);
            }}
          >
            Sign out
          </button>
        )}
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
