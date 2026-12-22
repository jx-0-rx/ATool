/* Service worker for the static OpenCode real-UI demo.
   - mock-api.js intercepts /api/*, /auth/* and the ATool plugin RPCs.
   - This file adds a small cache-first layer for the bundled OpenCode UI
     assets so reloads, client switches and resets boot from Cache Storage.
     Nothing here talks to a real backend or leaves the site's origin. */
importScripts("./mock-api.js");

const BUILD = "482a0fcaea30";
const STATIC_CACHE = "atool-oc-static-" + BUILD + "-v1";
const SCOPE_PATH = new URL("./", self.location.href).pathname;
const BYPASS = new Set(["sw.js", "mock-api.js", "mock-fixtures.js", "bridge.html"]);
const STATIC_FILE = /\.(?:js|mjs|css|wasm|woff2?|ttf|svg|png|jpe?g|webp|ico|json|txt|md|webmanifest|psbcpack)$/i;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("atool-oc-static-") && key !== STATIC_CACHE)
          .map((key) => caches.delete(key))
      );
    } catch {}
    await self.clients.claim();
  })());
});

async function serveStatic(event, request, url, isShell) {
  let cache = null;
  try {
    cache = await caches.open(STATIC_CACHE);
  } catch {}
  const key = new Request(url.origin + url.pathname, { method: "GET" });
  const store = (response) => {
    if (cache && response && response.ok && response.status === 200) {
      try {
        event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
      } catch {}
    }
  };

  if (!isShell) {
    if (cache) {
      const hit = await cache.match(key);
      if (hit) return hit;
    }
    const response = await fetch(request);
    store(response);
    return response;
  }

  // Navigation shell: prefer the network so a new deploy can update the UI,
  // and fall back to the cached copy when offline or on a flaky connection.
  try {
    const response = await fetch(request);
    store(response);
    return response;
  } catch (error) {
    if (cache) {
      const hit = await cache.match(key);
      if (hit) return hit;
    }
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE_PATH)) return;
  const rel = url.pathname.slice(SCOPE_PATH.length);
  if (!rel || rel.startsWith("api/") || rel.startsWith("auth/")) return;
  if (BYPASS.has(rel)) return;
  const isShell = rel === "" || rel === "index.html";
  if (!isShell && !STATIC_FILE.test(rel)) return;
  event.respondWith(serveStatic(event, request, url, isShell));
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "GET_BUILD") {
    const port = event.ports && event.ports[0];
    if (port) port.postMessage({ build: BUILD });
    else if (event.source) event.source.postMessage({ build: BUILD });
    return;
  }
  if (data.type === "BYPASS_NEXT_NAV") {
    const port = event.ports && event.ports[0];
    if (port) port.postMessage({ ok: true });
  }
  if (data.type === "STATIC_CACHE_INFO") {
    const port = event.ports && event.ports[0];
    const reply = async () => {
      let count = 0;
      let bytes = 0;
      let names = [];
      try {
        if (await caches.has(STATIC_CACHE)) {
          const cache = await caches.open(STATIC_CACHE);
          const keys = await cache.keys();
          count = keys.length;
          names = keys.map((k) => new URL(k.url).pathname.split("/").pop()).slice(0, 20);
          for (const key of keys) {
            const res = await cache.match(key);
            if (res) {
              const len = Number(res.headers.get("content-length"));
              if (Number.isFinite(len) && len > 0) bytes += len;
            }
          }
        }
      } catch {}
      if (port) port.postMessage({ cache: STATIC_CACHE, count, bytes, names });
      else if (event.source) event.source.postMessage({ cache: STATIC_CACHE, count, bytes, names });
    };
    event.waitUntil(reply());
  }
});
