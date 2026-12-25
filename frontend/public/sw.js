// Keeps the app shell available so the installed app opens without a connection.
// Data comes from the Worker on another origin and is never cached.
const CACHE = "shell-v1";

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
});

async function put(key, response) {
  const cache = await caches.open(CACHE);
  await cache.put(key, response);
}

// Pages: network first, so a new deploy shows up straight away.
async function page(event) {
  try {
    const response = await fetch(event.request);
    // Every route serves the same HTML; keying it as "/" keeps OAuth codes out of the cache.
    if (response.ok) event.waitUntil(put("/", response.clone()));
    return response;
  } catch (err) {
    const cached = await caches.match("/");
    if (cached) return cached;
    throw err;
  }
}

// Built assets have hashed names, so a cached copy never goes stale.
async function asset(event) {
  const cached = await caches.match(event.request);
  if (cached) return cached;
  const response = await fetch(event.request);
  // A missing file falls back to index.html, which must not be stored as an asset.
  if (response.ok && !response.headers.get("content-type")?.includes("text/html")) {
    event.waitUntil(put(event.request, response.clone()));
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") event.respondWith(page(event));
  else if (url.pathname.startsWith("/assets/")) event.respondWith(asset(event));
});
