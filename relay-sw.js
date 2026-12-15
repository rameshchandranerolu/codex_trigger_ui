"use strict";

const CACHE = "codex-chat-shell-pwa-v8";
const FILES = ["relay.html", "relay-other.html", "relay.js", "relay.css", "relay.webmanifest", "relay-other.webmanifest", "relay-icon.svg",
  "relay-icon-180.png", "relay-icon-192.png", "relay-icon-512.png", "relay-device.js", "relay-upload.js"];
const assets = new Map(FILES.map(name => {
  const url = new URL(name, self.location.href);
  return [url.pathname, url.href];
}));

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([...assets.values()])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("codex-chat-shell-") && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request, url = new URL(request.url);
  // Only the fixed, public app shell is cached. API calls, credentials, chat
  // responses, and all other websites bypass this worker completely.
  if (request.method !== "GET" || url.origin !== self.location.origin || !assets.has(url.pathname)) return;
  const canonical = assets.get(url.pathname);
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request, { cache: "no-cache" });
      if (response.ok && response.type !== "opaque") await cache.put(canonical, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(canonical);
      if (cached) return cached;
      throw error;
    }
  })());
});
