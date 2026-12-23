import { NextResponse } from "next/server";

interface Bucket {
  timestamps: number[];
}

const buckets = new Map<string, Bucket>();

// Daily global quota guard (prevents unexpected API spend spikes on public deployments)
let dailyCounterDate = new Date().toISOString().slice(0, 10);
let dailyGlobalCount = 0;

function getDailyCap(): number {
  const raw = Number(process.env.DAILY_API_CALL_CAP || 500);
  return Number.isFinite(raw) && raw > 0 ? raw : 500;
}

/**
 * Lightweight sliding-window per-IP rate limiter + daily global spend guard
 * for public extraction/query endpoints.
 */
export function checkRateLimit(
  request: Request,
  options: { keyPrefix: string; limit: number; windowMs: number }
): NextResponse | null {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dailyCounterDate) {
    dailyCounterDate = today;
    dailyGlobalCount = 0;
  }

  const dailyCap = getDailyCap();
  if (dailyGlobalCount >= dailyCap) {
    return NextResponse.json(
      {
        success: false,
        error:
          "Daily service quota reached. Please enter expenses manually or try again tomorrow.",
      },
      { status: 429, headers: { "Retry-After": "3600" } }
    );
  }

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
  dailyGlobalCount++;

  if (buckets.size > 5000) {
    for (const [k, v] of buckets.entries()) {
      if (v.timestamps.every((ts) => ts <= cutoff)) {
        buckets.delete(k);
      }
    }
  }

  return null;
}
