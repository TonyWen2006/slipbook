const SHARE_CACHE_NAME = "receipt-share-target-v1";
const SHARE_CACHE_KEY = "/__shared-receipt__";

/**
 * Reads and removes a shared receipt image OR PDF stashed by the Service Worker's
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
    const contentType = response.headers.get("Content-Type") || blob.type || "image/jpeg";
    const isPdf =
      contentType.includes("pdf") ||
      (encodedName ? decodeURIComponent(encodedName).toLowerCase().endsWith(".pdf") : false);

    const filename = encodedName
      ? decodeURIComponent(encodedName)
      : isPdf
        ? "shared-document.pdf"
        : "shared-receipt.jpg";

    await cache.delete(SHARE_CACHE_KEY);

    return new File([blob], filename, {
      type: isPdf ? "application/pdf" : contentType,
    });
  } catch {
    return null;
  }
}
