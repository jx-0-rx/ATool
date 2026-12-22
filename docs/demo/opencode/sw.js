/* Static mock-backend service worker for the real OpenCode web UI demo. */
importScripts("./mock-api.js");

const BUILD = "482a0fcaea30";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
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
});
