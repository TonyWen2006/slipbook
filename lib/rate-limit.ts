import { NextResponse } from "next/server";

interface Bucket {
  timestamps: number[];
}

const buckets = new Map<string, Bucket>();

/**
 * Lightweight sliding-window per-IP rate limiter for public AI endpoints.
 */
export function checkRateLimit(
  request: Request,
  options: { keyPrefix: string; limit: number; windowMs: number }
): NextResponse | null {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "local";

  const bucketKey = `${options.keyPrefix}:${ip}`;
  const now = Date.now();
  const cutoff = now - options.windowMs;

  const entry = buckets.get(bucketKey) ?? { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);

  if (entry.timestamps.length >= options.limit) {
    const oldest = entry.timestamps[0] ?? now;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + options.windowMs - now) / 1000)
    );
    return NextResponse.json(
      {
        success: false,
        error: `Rate limit exceeded. Please try again in ${retryAfterSec}s.`,
      },
      {
        status: 429,
        headers: { "Retry-After": String(retryAfterSec) },
      }
    );
  }

  entry.timestamps.push(now);
  buckets.set(bucketKey, entry);

  // Prevent unbounded memory growth on long-running instances
  if (buckets.size > 5000) {
    for (const [k, v] of buckets.entries()) {
      if (v.timestamps.every((ts) => ts <= cutoff)) {
        buckets.delete(k);
      }
    }
  }

  return null;
}
