const SHARE_CACHE_NAME = "receipt-share-target-v1";
const SHARE_CACHE_KEY = "/__shared-receipt__";
const APP_SHELL_CACHE = "slipbook-shell-v7";
const OFFLINE_ROUTES = ["/dashboard", "/scan", "/expenses", "/inbox", "/assistant", "/insights", "/reconcile", "/settings", "/help"];

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith("slipbook-shell-") && k !== APP_SHELL_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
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
    // Never cache auth/callback pages or navigation responses carrying query data.
    if (!OFFLINE_ROUTES.includes(url.pathname)) return;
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
          if (res && res.ok) await cache.put(event.request, res.clone()).catch(() => {});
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
  const url = new URL(request.url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(request, { signal: controller.signal });
    if (res.ok && !res.redirected && !url.search && res.headers.get("content-type")?.includes("text/html")) {
      await cache.put(request, res.clone()).catch(() => {});
    }
    return res;
  } catch {
    // Returning dashboard HTML at /scan or /settings causes Next hydration and
    // routing mismatches. Serve only the requested page; otherwise show a clear
    // offline message with links to pages actually cached on this device.
    const cached = await cache.match(request);
    if (cached) return cached;
    if (url.pathname === "/scan" && url.searchParams.get("source") === "share") {
      const scan = await cache.match("/scan");
      if (scan) return scan;
    }
    const available = [];
    for (const route of OFFLINE_ROUTES) if (await cache.match(route)) available.push(route);
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Slipbook Offline</title><style>body{font:16px system-ui,sans-serif;padding:32px;max-width:480px;margin:auto}a{display:block;padding:12px 0;color:inherit}</style><h1>Slipbook is offline / 当前离线</h1><p>This page is not cached yet. Your local ledger is not deleted. Reconnect or reopen a cached page below.</p><p>当前页面尚未缓存，已有本地账单不会被删除。请联网，或打开已缓存的页面。</p>${available.map(route=>`<a href="${route}">${route.slice(1)}</a>`).join("")}</html>`,{status:503,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}});
  } finally {
    clearTimeout(timer);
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
