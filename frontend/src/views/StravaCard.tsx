// Connecting the signed-in user's Strava account.
import { useEffect, useState } from "preact/hooks";
import { completeStravaConnect, disconnectStrava, getStravaStatus, startStravaConnect, type StravaStatus } from "../api.ts";

export function StravaCard({ onAuthError }: { onAuthError: (err: unknown) => void }) {
  const [status, setStatus] = useState<StravaStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      onAuthError(err);
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const load = async () => setStatus(await getStravaStatus());

  useEffect(() => {
    // Strava's redirect comes back through the Worker with these; finish it signed in.
    const params = new URLSearchParams(window.location.search);
    const code = params.get("strava_code");
    const state = params.get("strava_state");
    const denied = params.get("strava_error");
    if (code || denied) window.history.replaceState(null, "", "/integrations");
    void run(async () => {
      try {
        if (denied) throw new Error(denied === "access_denied" ? "Strava access was declined." : `Strava: ${denied}`);
        if (code && state) await completeStravaConnect(code, state, params.get("strava_scope") ?? "");
      } finally {
        await load();
      }
    });
  }, []);

  return (
    <div class="integration-card">
      <div class="integration-card-header">
        <div class="integration-icon">S</div>
        <div class="integration-info">
          <h3 class="integration-name">Strava</h3>
          <p class="integration-description">Import a day's activity calories from your Strava account.</p>
        </div>
        {status && (
          <span class={`status-badge status-badge--${status.connected ? "connected" : "disconnected"}`}>
            {status.connected ? "Connected" : "Not connected"}
          </span>
        )}
      </div>
      <div class="integration-card-body">
        {error && <p class="inline-error">{error}</p>}
        {status && !status.configured && <p class="integration-detail">Strava isn't set up on this server.</p>}
        {status?.connected && (
          <>
            <p class="integration-detail">
              {status.athlete_name ? `Connected as ${status.athlete_name}. ` : ""}
              Import from the Nutrition tab. Disconnecting also deletes the imported activities.
            </p>
            <div class="integration-actions">
              <button
                type="button"
                class="btn-danger"
                disabled={busy}
                onClick={() => void run(async () => { await disconnectStrava(); await load(); })}
              >
                Disconnect
              </button>
            </div>
          </>
        )}
        {status?.configured && !status.connected && (
          <div class="integration-actions">
            <button
              type="button"
              class="btn-primary"
              disabled={busy}
              onClick={() => void run(async () => {
                window.location.href = (await startStravaConnect()).redirect_url;
              })}
            >
              Connect with Strava
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
