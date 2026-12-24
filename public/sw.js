const SHARE_CACHE_NAME = "receipt-share-target-v1";
const SHARE_CACHE_KEY = "/__shared-receipt__";
const APP_SHELL_CACHE = "slipbook-shell-v6";

self.addEventListener("install", () => {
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

  // 2. Never intercept API calls, non-GET requests, or Next.js RSC Flight payloads
  if (
    event.request.method !== "GET" ||
    url.pathname.startsWith("/api/") ||
    url.searchParams.has("_rsc") ||
    event.request.headers.get("RSC") === "1"
  ) {
    return;
  }

  if (url.origin !== self.location.origin) return;

  // 3. Navigation requests: Network-First (8s timeout for mobile resume) -> cache fallback
  if (event.request.mode === "navigate") {
    event.respondWith(networkFirstNavigate(event.request));
    return;
  }

  // 4. Static immutable assets (_next/static, icons, manifest, pdf worker)
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.endsWith(".png") ||
    url.pathname === "/manifest.json" ||
    url.pathname === "/pdf.worker.min.mjs"
  ) {
    event.respondWith(
      caches.open(APP_SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        try {
          const res = await fetch(event.request);
          if (res && res.ok) cache.put(event.request, res.clone());
          return res;
        } catch {
          return new Response("", { status: 503 });
        }
      })
    );
  }
});

async function networkFirstNavigate(request) {
  const cache = await caches.open(APP_SHELL_CACHE);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    if (res && res.ok) {
      cache.put(request, res.clone());
    }
    return res;
  } catch {
    return (
      (await cache.match(request)) ||
      (await cache.match("/dashboard")) ||
      new Response("Offline", { status: 503 })
    );
  }
}

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const files = formData.getAll("receipt");
    const file =
      files.find((f) => f && typeof f.arrayBuffer === "function") ||
      formData.get("receipt");

    if (file && typeof file.arrayBuffer === "function") {
      const cache = await caches.open(SHARE_CACHE_NAME);
      const buffer = await file.arrayBuffer();
      const lowerName = (file.name || "").toLowerCase();
      const inferredType =
        file.type ||
        (lowerName.endsWith(".pdf") ? "application/pdf" : "image/jpeg");
      const response = new Response(buffer, {
        headers: {
          "Content-Type": inferredType,
          "X-Shared-Filename": encodeURIComponent(
            file.name ||
              (inferredType === "application/pdf" ? "shared.pdf" : "receipt.jpg")
          ),
        },
      });
      await cache.put(SHARE_CACHE_KEY, response);
    }
  } catch (err) {
    console.error("[sw] share-target failed:", err);
  }

  // Response.redirect() strictly requires an absolute URL in Service Workers!
  const targetUrl = new URL("/scan?source=share", self.location.origin).href;
  return Response.redirect(targetUrl, 303);
}
