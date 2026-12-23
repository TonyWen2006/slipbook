"use client";

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getClientApiToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 30_000) {
    return cachedToken.token;
  }
  const res = await fetch("/api/token", { cache: "no-store" });
  if (!res.ok) return "";
  const data = await res.json();
  if (data?.token) {
    cachedToken = { token: data.token, expiresAt: Number(data.expiresAt) || Date.now() + 300_000 };
    return data.token;
  }
  return "";
}

/**
 * Fetches an internal AI endpoint with a short-lived HMAC X-RT-Token header.
 */
export async function fetchAiEndpoint(
  url: string,
  payload: unknown
): Promise<Response> {
  const token = await getClientApiToken();
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-RT-Token": token } : {}),
    },
    body: JSON.stringify(payload),
  });
}
