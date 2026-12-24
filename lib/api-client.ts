"use client";

let cachedToken: { token: string; expiresAt: number } | null = null;
let tokenRequest: Promise<string> | null = null;

async function getClientApiToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedToken && Date.now() < cachedToken.expiresAt - 30_000) {
    return cachedToken.token;
  }
  if (tokenRequest) return tokenRequest;
  tokenRequest = (async () => {
  try {
    const res = await fetch("/api/token", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!res.ok) return "";
    const data = await res.json();
    if (data?.token) {
      cachedToken = {
        token: data.token,
        expiresAt: Number(data.expiresAt) || Date.now() + 300_000,
      };
      return data.token;
    }
  } catch {
    // network error
  }
  return "";
  })();
  try { return await tokenRequest; } finally { tokenRequest=null; }
}

/** Gateway errors can arrive as HTML; keep the JSON contract for existing callers. */
async function normalizeApiResponse(response: Response): Promise<Response> {
  if (response.headers.get("content-type")?.includes("json")) {
    try { await response.clone().json(); return response; } catch { /* invalid JSON */ }
  }
  const status = response.ok ? 502 : response.status;
  return new Response(JSON.stringify({success:false,error:status===504?"Service timed out. Please try again.":"Service returned an invalid response. Please try again."}),{status:status>=400&&status<=599?status:502,headers:{"Content-Type":"application/json"}});
}

/**
 * Fetches an internal endpoint with a short-lived HMAC X-RT-Token header.
 * Automatically refreshes the token and retries once on HTTP 403 (critical when
 * an installed standalone PWA wakes up after hours in background suspension).
 */
export async function fetchAiEndpoint(
  url: string,
  payload: unknown
): Promise<Response> {
  const token = await getClientApiToken(false);
  const res = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-RT-Token": token } : {}),
    },
    body: JSON.stringify(payload),
  });

  if (res.status === 403) {
    cachedToken = null;
    const freshToken = await getClientApiToken(true);
    if (freshToken) {
      return normalizeApiResponse(await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-RT-Token": freshToken,
        },
        body: JSON.stringify(payload),
      }));
    }
  }

  return normalizeApiResponse(res);
}
