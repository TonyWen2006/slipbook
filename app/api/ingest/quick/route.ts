import { NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/rate-limit";
import { CURRENCIES, getTodayISO } from "@/lib/types/expense";

export const runtime = "nodejs";

const QuickIngestSchema = z.object({
  merchant: z.string().trim().min(1),
  amount: z.coerce.number().finite().positive(),
  currency: z.enum(CURRENCIES).catch("HKD").default("HKD"),
  occurred_at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}/)
    .catch(getTodayISO())
    .default(getTodayISO()),
  source: z.string().trim().catch("shortcut").default("shortcut"),
  raw_text: z.string().trim().catch("").default(""),
});

/**
 * Webhook endpoint for iOS Shortcuts (Apple Wallet / PayMe / Bank notification)
 * and Android Tasker/MacroDroid.
 * Validates & normalizes the payload and returns a deep link to Slipbook's
 * Review Queue (/scan?ingest=...) so local-only users can confirm in 1 tap!
 */
export async function POST(request: Request) {
  const limited = await checkRateLimit(request, {
    keyPrefix: "quick-ingest",
    limit: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (limited) return limited;

  try {
    const body = await request.json();
    const parsed = QuickIngestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Expected JSON with at least { merchant, amount }.",
        },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const date = d.occurred_at.slice(0, 10);
    const params = new URLSearchParams({
      ingest: "1",
      merchant: d.merchant,
      amount: String(Number(d.amount.toFixed(2))),
      currency: d.currency,
      date,
      source: d.source,
    });

    return NextResponse.json({
      success: true,
      data: {
        merchant_name: d.merchant,
        total_amount: Number(d.amount.toFixed(2)),
        currency: d.currency,
        transaction_date: date,
        source: d.source,
        openUrl: `/scan?${params.toString()}`,
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Invalid payload",
      },
      { status: 400 }
    );
  }
}
