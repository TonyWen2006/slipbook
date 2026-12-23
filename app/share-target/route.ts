import { NextResponse } from "next/server";

/**
 * Fallback handler for /share-target if the Service Worker has not activated yet
 * on a user's very first visit — prevents HTTP 405 errors.
 */
export async function POST(request: Request) {
  return NextResponse.redirect(new URL("/scan?source=share-fallback", request.url), 303);
}

export async function GET(request: Request) {
  return NextResponse.redirect(new URL("/scan", request.url), 302);
}
