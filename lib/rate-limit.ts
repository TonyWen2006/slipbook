import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";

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
export async function checkRateLimit(
  request: Request,
  options: { keyPrefix: string; limit: number; windowMs: number; paid?: boolean }
): Promise<NextResponse | null> {
  const paid = options.paid ?? !["api-token", "quick-ingest"].includes(options.keyPrefix);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (key && url) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
    const bucket = options.keyPrefix + ":" + createHash("sha256").update(ip).digest("hex");
    try {
      const client = createClient(url, key, {auth: {persistSession: false, autoRefreshToken: false}});
      const {data, error} = await client.rpc("consume_slipbook_quota", {
        bucket, window_seconds: Math.ceil(options.windowMs / 1000), max_requests: options.limit,
        daily_cap: paid ? Math.floor(getDailyCap()) : 0,
      });
      if (error) throw new Error(error.message);
      return data === true ? null : NextResponse.json({success: false, error: "API quota reached. Please try again later."}, {status: 429, headers: {"Retry-After": "60"}});
    } catch {
      return NextResponse.json({success: false, error: "Quota service temporarily unavailable."}, {status: 503});
    }
  }
  if (paid && process.env.NODE_ENV === "production") {
    return NextResponse.json({success: false, error: "Production quota service not configured."}, {status: 503});
  }
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dailyCounterDate) {
    dailyCounterDate = today;
    dailyGlobalCount = 0;
  }

  const dailyCap = getDailyCap();
  if (paid && dailyGlobalCount >= dailyCap) {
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
  if (paid) dailyGlobalCount++;

  if (buckets.size > 5000) {
    for (const [k, v] of buckets.entries()) {
      if (v.timestamps.every((ts) => ts <= cutoff)) {
        buckets.delete(k);
      }
    }
  }

  return null;
}
