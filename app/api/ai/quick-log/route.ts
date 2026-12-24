import { NextResponse } from "next/server";
import { z } from "zod";
import { extractJsonString, resolveTextProvider } from "@/lib/ai-provider";
import { verifyApiToken, verifySameOrigin } from "@/lib/api-token";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  CURRENCIES,
  EXPENSE_CATEGORIES,
  getTodayISO,
} from "@/lib/types/expense";

export const runtime = "nodejs";

const QuickLogSchema = z.object({
  type: z.enum(["expense","income","refund","transfer"]).catch("expense").default("expense"),
  income_category: z.enum(["salary","bonus","freelance","scholarship","allowance","gift","investment","other"]).catch("other").default("other"),
  merchant_name: z.string().trim().catch(""),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .catch(getTodayISO()),
  total_amount: z.coerce.number().finite().positive(),
  currency: z.enum(CURRENCIES).catch("HKD"),
  category: z.enum(EXPENSE_CATEGORIES).catch("other"),
  notes: z.string().trim().catch(""),
  tags: z.array(z.string()).catch([]),
});

export async function POST(request: Request) {
  try {
    if (!verifySameOrigin(request) || !verifyApiToken(request.headers.get("x-rt-token"))) {
      return NextResponse.json(
        { success: false, error: "Invalid or expired request token. Please refresh." },
        { status: 403 }
      );
    }

    const config = resolveTextProvider();
    if (!config) {
      return NextResponse.json(
        { success: false, error: "AI API key is not configured." },
        { status: 500 }
      );
    }

    const body = await request.json();
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    const defaultCurrency =
      typeof body?.defaultCurrency === "string" ? body.defaultCurrency : "HKD";

    if (!text || text.length > 2000) {
      return NextResponse.json(
        { success: false, error: "Please enter a sentence like '午饭 45'." },
        { status: 400 }
      );
    }

    const rateLimited = await checkRateLimit(request, {
      keyPrefix: "ai-quick-log",
      limit: 40,
      windowMs: 10 * 60 * 1000,
    });
    if (rateLimited) return rateLimited;

    const requestBody: Record<string, unknown> = {
      model: config.model,
      temperature: 0,
      max_tokens: 400,
      messages: [
        {
          role: "system",
          content: `Parse a short spoke or typed personal ledger note into strict JSON. Identify type: expense, income, refund, transfer. Income is actual earnings or gifts received; refunds reduce expenses; transfer is only between the same person’s own accounts or top-ups. Never classify an uncertain transfer as confirmed income. Income categories: salary, bonus, freelance, scholarship, allowance, gift, investment, other. Amounts are always positive. The user will confirm type and accounts.
Today is ${getTodayISO()}. Default currency is ${defaultCurrency}.
Categories: ${EXPENSE_CATEGORIES.join(", ")}.
Currencies: ${CURRENCIES.join(", ")}.
Rule: "merchant_name" MUST be non-empty. If no store name is mentioned (e.g. "午饭 45"), use the meal/item description (e.g. "午饭") as merchant_name.
Return ONLY JSON:
{"type":"expense","income_category":"other","merchant_name":"","date":"YYYY-MM-DD","total_amount":0,"currency":"${defaultCurrency}","category":"food","notes":"","tags":[]}`,
        },
        { role: "user", content: text },
      ],
    };

    if (config.provider === "deepseek") {
      requestBody.thinking = { type: "disabled" };
      requestBody.response_format = { type: "json_object" };
    } else {
      requestBody.enable_thinking = false;
    }

    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
        signal: AbortSignal.timeout(20_000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(requestBody),
    });

    const json = await res.json();
    if (!res.ok) {
      return NextResponse.json(
        { success: false, error: json?.error?.message || "AI parse failed" },
        { status: 500 }
      );
    }

    const raw = json?.choices?.[0]?.message?.content ?? "";
    const parsed = QuickLogSchema.safeParse(JSON.parse(extractJsonString(raw)));
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Could not parse an amount and description from your input.",
        },
        { status: 422 }
      );
    }

    const data = {
      ...parsed.data,
      merchant_name:
        parsed.data.merchant_name ||
        parsed.data.notes ||
        text.replace(/\d+(?:\.\d+)?/g, "").trim() ||
        "Expense",
    };

    return NextResponse.json({ success: true, data });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Quick log failed",
      },
      { status: 500 }
    );
  }
}
