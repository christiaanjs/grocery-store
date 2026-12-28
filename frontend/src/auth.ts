const WORKER_BASE = import.meta.env.VITE_WORKER_URL ?? "";
const STORAGE_KEY_CLIENT = "oauth_client_id";
const STORAGE_KEY_ACCESS = "oauth_access_token";
const STORAGE_KEY_REFRESH = "oauth_refresh_token";
const STORAGE_KEY_EXP = "oauth_exp";
const SESSION_KEY_VERIFIER = "oauth_code_verifier";

// ── PKCE helpers ──────────────────────────────────────────────────────────

function base64url(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

async function generateCodeVerifier(): Promise<string> {
  const buf = crypto.getRandomValues(new Uint8Array(32));
  return base64url(buf.buffer);
}

async function codeChallenge(verifier: string): Promise<string> {
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return base64url(digest);
}

// ── DCR ───────────────────────────────────────────────────────────────────

async function ensureClientId(): Promise<string> {
  let clientId = localStorage.getItem(STORAGE_KEY_CLIENT);
  if (clientId) return clientId;

  const res = await fetch(`${WORKER_BASE}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [`${location.origin}/callback`],
    }),
  });
  if (!res.ok) throw new Error(`DCR failed: ${res.status}`);
  const data = (await res.json()) as { client_id: string };
  clientId = data.client_id;
  localStorage.setItem(STORAGE_KEY_CLIENT, clientId);
  return clientId;
}

// ── Token storage ─────────────────────────────────────────────────────────

export function getAccessToken(): string | null {
  return localStorage.getItem(STORAGE_KEY_ACCESS);
}

function storeTokens(accessToken: string, refreshToken: string, expiresIn: number) {
  localStorage.setItem(STORAGE_KEY_ACCESS, accessToken);
  localStorage.setItem(STORAGE_KEY_REFRESH, refreshToken);
  localStorage.setItem(STORAGE_KEY_EXP, String(Date.now() + expiresIn * 1000));
}

export function clearTokens() {
  localStorage.removeItem(STORAGE_KEY_ACCESS);
  localStorage.removeItem(STORAGE_KEY_REFRESH);
  localStorage.removeItem(STORAGE_KEY_EXP);
  sessionStorage.removeItem(SESSION_KEY_VERIFIER);
}

function isExpiringSoon(): boolean {
  const exp = localStorage.getItem(STORAGE_KEY_EXP);
  if (!exp) return true;
  return Date.now() > Number(exp) - 5 * 60 * 1000; // 5 min buffer
}

// ── Refresh ───────────────────────────────────────────────────────────────

// Throws when the refresh fails for a reason that may pass (offline, server error),
// so the session is kept. Tokens are cleared only when the server rejects them.
async function refreshAccessToken(): Promise<void> {
  const refreshToken = localStorage.getItem(STORAGE_KEY_REFRESH);
  const clientId = localStorage.getItem(STORAGE_KEY_CLIENT);
  if (!refreshToken || !clientId) {
    clearTokens();
    return;
  }

  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });

  const res = await fetch(`${WORKER_BASE}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  // Signed out, or signed in again, while the request was in flight.
  const superseded = () => localStorage.getItem(STORAGE_KEY_REFRESH) !== refreshToken;

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (data.error === "invalid_grant" || data.error === "invalid_client") {
      if (!superseded()) clearTokens();
      return;
    }
    throw new Error(`Could not refresh the session: ${res.status}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };
  if (!superseded()) storeTokens(data.access_token, data.refresh_token, data.expires_in);
}

// A refresh token works only once, so parallel requests (in this tab or another)
// must share one refresh rather than each spending the same token.
let pendingRefresh: Promise<void> | null = null;

function refreshOnce(): Promise<void> {
  const run = async () => {
    // Another tab may have refreshed while this one waited for the lock.
    if (isExpiringSoon()) await refreshAccessToken();
  };
  pendingRefresh ??= (async () => {
    try {
      if (navigator.locks) await navigator.locks.request("oauth-refresh", run);
      else await run();
    } finally {
      pendingRefresh = null;
    }
  })();
  return pendingRefresh;
}

// ── Auth flow entry points ────────────────────────────────────────────────

export async function startLogin(provider: "github" | "google") {
  const clientId = await ensureClientId();
  const verifier = await generateCodeVerifier();
  const challenge = await codeChallenge(verifier);
  sessionStorage.setItem(SESSION_KEY_VERIFIER, verifier);

  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: `${location.origin}/callback`,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: crypto.randomUUID(),
  });

  location.href = `${WORKER_BASE}/authorize/${provider}?${params}`;
}

export async function handleCallback(searchParams: URLSearchParams): Promise<void> {
  const code = searchParams.get("code");
  if (!code) throw new Error("No code in callback URL");

  const verifier = sessionStorage.getItem(SESSION_KEY_VERIFIER);
  if (!verifier) throw new Error("No code_verifier in session — callback arrived without a prior login attempt");

  const clientId = localStorage.getItem(STORAGE_KEY_CLIENT);
  if (!clientId) throw new Error("No client_id stored");

  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: `${location.origin}/callback`,
    client_id: clientId,
  });

  const res = await fetch(`${WORKER_BASE}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token exchange failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };
  storeTokens(data.access_token, data.refresh_token, data.expires_in);
  sessionStorage.removeItem(SESSION_KEY_VERIFIER);
}

// ── Token getter with auto-refresh ───────────────────────────────────────

/** Returns null when signed out; throws if an expired token can't be refreshed right now. */
export async function getValidToken(): Promise<string | null> {
  if (!getAccessToken()) return null;
  if (isExpiringSoon()) {
    try {
      await refreshOnce();
    } catch (err) {
      // The refresh starts early, so the current token may still be good.
      if (Date.now() >= Number(localStorage.getItem(STORAGE_KEY_EXP))) throw err;
    }
  }
  return getAccessToken();
}
