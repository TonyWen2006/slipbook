const SHARE_CACHE_NAME = "receipt-share-target-v1";
const SHARE_CACHE_KEY = "/__shared-receipt__";

/**
 * Reads and removes a receipt image stashed by the Service Worker's
 * Web Share Target handler.
 */
export async function consumeSharedReceiptImage(): Promise<File | null> {
  if (typeof window === "undefined" || !("caches" in window)) {
    return null;
  }

  try {
    const cache = await caches.open(SHARE_CACHE_NAME);
    const response = await cache.match(SHARE_CACHE_KEY);
    if (!response) return null;

    const blob = await response.blob();
    const encodedName = response.headers.get("X-Shared-Filename");
    const filename = encodedName ? decodeURIComponent(encodedName) : "shared-receipt.jpg";

    await cache.delete(SHARE_CACHE_KEY);

    return new File([blob], filename, {
      type: blob.type || "image/jpeg",
    });
  } catch {
    return null;
  }
}
