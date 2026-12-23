const SHARE_CACHE_NAME = "receipt-share-target-v1";
const SHARE_CACHE_KEY = "/__shared-receipt__";
const APP_SHELL_CACHE = "rt-app-shell-v2";
const PRECACHE_URLS = [
  "/",
  "/dashboard",
  "/scan",
  "/expenses",
  "/reconcile",
  "/insights",
  "/assistant",
  "/settings",
  "/manifest.json",
  "/icon-192x192.png",
  "/icon-512x512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(APP_SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== APP_SHELL_CACHE && k !== SHARE_CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // 1. Intercept Web Share Target POST /share-target
  if (event.request.method === "POST" && url.pathname === "/share-target") {
    event.respondWith(handleShareTarget(event.request));
    return;
  }

  // 2. Never cache API calls or non-GET requests
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/")) {
    return;
  }

  // 3. Stale-While-Revalidate for same-origin pages & static assets (true offline cold start)
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(APP_SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        const networkPromise = fetch(event.request)
          .then((res) => {
            if (res && res.ok) {
              cache.put(event.request, res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const netRes = await networkPromise;
        if (netRes) return netRes;
        // Fallback to cached dashboard shell when navigating offline
        if (event.request.mode === "navigate") {
          return (await cache.match("/dashboard")) || new Response("Offline", { status: 503 });
        }
        return new Response("Offline", { status: 503 });
      })
    );
  }
});

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const file = formData.get("receipt");

    if (file && typeof file.arrayBuffer === "function") {
      const cache = await caches.open(SHARE_CACHE_NAME);
      const buffer = await file.arrayBuffer();
      const response = new Response(buffer, {
        headers: {
          "Content-Type": file.type || "image/jpeg",
          "X-Shared-Filename": encodeURIComponent(file.name || "receipt.jpg"),
        },
      });
      await cache.put(SHARE_CACHE_KEY, response);
    }
  } catch (err) {
    console.error("[sw] share-target failed:", err);
  }

  return Response.redirect("/scan?source=share", 303);
}
