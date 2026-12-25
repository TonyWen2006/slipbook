import { NextResponse } from "next/server";
import {
  isSigningSecretConfigured,
  signApiToken,
  verifySameOrigin,
} from "@/lib/api-token";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json(
      { success: false, error: "Forbidden origin." },
      { status: 403 }
    );
  }

  if (!isSigningSecretConfigured()) {
    return NextResponse.json(
      { success: false, error: "Server signing secret is not configured." },
      { status: 503 }
    );
  }

  const limited = await checkRateLimit(request, {
    keyPrefix: "api-token",
    limit: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (limited) return limited;

  const { token, expiresAt } = signApiToken();
  return NextResponse.json({ token, expiresAt }, {headers: {"Cache-Control": "no-store"}});
}
