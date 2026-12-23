const SHARE_CACHE_NAME = "receipt-share-target-v1";
const SHARE_CACHE_KEY = "/__shared-receipt__";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Intercept Web Share Target POST /share-target
  if (event.request.method === "POST" && url.pathname === "/share-target") {
    event.respondWith(handleShareTarget(event.request));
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
