import crypto from "node:crypto";

const TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

function getSecret(): string {
  return (
    process.env.API_SIGNING_SECRET ||
    process.env.DEEPSEEK_API_KEY ||
    process.env.DASHSCOPE_API_KEY ||
    "receipt-tracker-local-dev-secret"
  );
}

/**
 * Generates a short-lived stateless HMAC-SHA256 token for browser clients.
 */
export function signApiToken(): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const nonce = crypto.randomBytes(8).toString("hex");
  const payload = `${expiresAt}.${nonce}`;
  const sig = crypto
    .createHmac("sha256", getSecret())
    .update(payload)
    .digest("hex");
  return { token: `${payload}.${sig}`, expiresAt };
}

export function verifyApiToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;

  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  if (!/^[0-9a-f]{64}$/i.test(sig)) return false;

  const expected = crypto
    .createHmac("sha256", getSecret())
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
