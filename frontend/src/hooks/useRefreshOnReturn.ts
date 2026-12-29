import { useEffect, useRef } from "preact/hooks";

// Short trips away (copying something, checking a message) aren't worth a reload.
export const MIN_AWAY_MS = 30_000;

/** Calls `refresh` when the app comes back after being in the background for a while. */
export function useRefreshOnReturn(refresh: () => void): void {
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => {
    let hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
    function onChange() {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt !== null && Date.now() - hiddenAt >= MIN_AWAY_MS) latest.current();
      hiddenAt = null;
    }
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
}
