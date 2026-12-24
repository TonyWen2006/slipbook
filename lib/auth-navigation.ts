/** Only permit local application paths after authentication. */
export function safeAuthNext(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\x00-\x1f\x7f]/.test(value)) return "/dashboard";
  try {
    const url = new URL(value, "https://slipbook.invalid");
    if (url.origin !== "https://slipbook.invalid") return "/dashboard";
    if (url.pathname === "/login" || url.pathname.startsWith("/auth/") || url.pathname.startsWith("/api/")) return "/dashboard";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/dashboard";
  }
}
