// BoomSky service worker: precache the app shell, network-first for same-origin GET.
const CACHE_NAME = "boomsky-v1";
const PRECACHE_URLS = [
  "./",
  "index.html",
  "styles.css",
  "manifest.webmanifest",
  "schedule.json",
  "favicon-orange.svg",
  "favicon-navy.svg",
  "js/app.js",
  "js/api.js",
  "js/shield.js",
  "js/richtext.js",
  "js/composer.js",
  "js/dom.js",
  "js/follows.js",
  "js/games.js",
  "js/media.js",
  "js/posts.js",
  "js/storage.js",
  "icons/icon-192.png",
];

const SCOPE_URL = new URL(self.registration ? self.registration.scope : self.location.href);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(
          PRECACHE_URLS.map((path) => new Request(new URL(path, self.location).href, { cache: "reload" }))
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("boomsky-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isInScope(url) {
  return url.origin === self.location.origin && url.pathname.startsWith(SCOPE_URL.pathname);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Cross-origin requests are never intercepted or cached.
  if (!isInScope(url)) return;

  event.respondWith(networkFirst(event, request, url));
});

async function networkFirst(event, request, url) {
  const cacheKey = url.href;
  try {
    // Navigate requests cannot be re-initialised, so refetch by URL for them.
    const networkRequest =
      request.mode === "navigate"
        ? fetch(request.url, { cache: "no-cache" })
        : fetch(request, { cache: "no-cache" });
    const response = await networkRequest;

    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy))
      );
    }
    return response;
  } catch (err) {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    if (request.mode === "navigate") {
      const shell = await cache.match(new URL("index.html", self.location).href);
      if (shell) return shell;
    }
    return Response.error();
  }
}
