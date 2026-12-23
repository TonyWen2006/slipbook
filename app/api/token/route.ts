import { NextResponse } from "next/server";
import { signApiToken } from "@/lib/api-token";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const limited = checkRateLimit(request, {
    keyPrefix: "api-token",
    limit: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (limited) return limited;

  const { token, expiresAt } = signApiToken();
  return NextResponse.json({ token, expiresAt });
}
