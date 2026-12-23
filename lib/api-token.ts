import crypto from "node:crypto";

const TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Ephemeral per-process secret for local dev/test only (NEVER hardcoded, NEVER used in production)
let devEphemeralSecret: string | null = null;

function getSecret(): string | null {
  const configured = process.env.API_SIGNING_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    return null; // Fail closed in production
  }
  if (!devEphemeralSecret) {
    devEphemeralSecret = crypto.randomBytes(32).toString("hex");
  }
  return devEphemeralSecret;
}

export function isSigningSecretConfigured(): boolean {
  return getSecret() !== null;
}

/**
 * Blocks cross-origin browser requests from third-party sites.
 */
export function verifySameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host =
    request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (!origin || !host) return true;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

/**
 * Generates a short-lived stateless HMAC-SHA256 token for same-origin browser clients.
 */
export function signApiToken(): { token: string; expiresAt: number } {
  const secret = getSecret();
  if (!secret) {
    throw new Error("API_SIGNING_SECRET is not configured.");
  }
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const nonce = crypto.randomBytes(8).toString("hex");
  const payload = `${expiresAt}.${nonce}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("hex");
  return { token: `${payload}.${sig}`, expiresAt };
}

export function verifyApiToken(token: string | null | undefined): boolean {
  const secret = getSecret();
  if (!secret || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;

  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  if (!/^[0-9a-f]{64}$/i.test(sig)) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${expStr}.${nonce}`)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(sig, "hex"),
      Buffer.from(expected, "hex")
    );
  } catch {
    return false;
  }
}
