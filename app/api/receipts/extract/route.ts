import { NextResponse } from "next/server";
import { extractJsonString, resolveVisionProvider } from "@/lib/ai-provider";
import { verifyApiToken, verifySameOrigin } from "@/lib/api-token";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  BatchReceiptExtractionSchema,
  CURRENCIES,
  EXPENSE_CATEGORIES,
  ReceiptExtractionSchema,
  getTodayISO,
  type ReceiptExtractionResult,
} from "@/lib/types/expense";

export const runtime = "nodejs";
export const maxDuration = 30;
export const PROMPT_VERSION = "v2.4";

const SYSTEM_PROMPT = `You are a fast, high-precision receipt and billing-statement extractor.
The image may be EITHER:
1) A single paper/digital receipt (extract 1 expense with its line items), OR
2) A multi-transaction list / statement screenshot (e.g. Octopus 八達通, Alipay, WeChat Pay, Apple Pay, Bank statement — extract up to 30 transaction rows).

Rules:
- Include income, expense, refund and own-account transfers. Set "type" to "income" for actual earnings, gifts or other receipts, "refund" for returned spending, "transfer" for explicit own-account transfers/top-ups, and "expense" for purchases.
- Do not infer ownership from a generic transfer. If direction or type is uncertain, add "type" to uncertain_fields and leave confidence low; user checks it. Use positive amounts. For income set income_category to salary, bonus, freelance, scholarship, allowance, gift, investment or other.
- Independently preserve the original signed direction relative to the account shown on the screenshot: statement_direction "in" for plus/credit received, "out" for minus/debit paid, "unknown" if unclear. Detect statement_account from the document itself: octopus, alipay, wechat, bank, credit, cash, unknown. Use the same account hint for each row on a single account statement. Never infer the other account from a generic transfer. On Octopus transaction history a green +1000 "八達通轉賬" is IN to Octopus (transfer, not income); a negative transfer is OUT. Do not reverse directions. If account or sign is unclear mark the field uncertain.
- Legacy is_refund is true only for refunds.
- For multi-transaction statement lists, keep "items": [] (do not duplicate merchant name into items).
- For a single itemized receipt, extract line items cleanly AND include optional numeric "subtotal", "discount", "service_charge", "tax", "tip" if shown on the receipt so totals can be audited.
- Supported currencies: ${CURRENCIES.join(", ")} (default "HKD" for Hong Kong merchants/Octopus, "CNY" for Mainland China).
- Supported categories: ${EXPENSE_CATEGORIES.join(", ")}.
- Set "is_warranty": true and "warranty_months": 12 ONLY for electronics, appliances, or durable goods.
- If any field (like a cut-off date) is missing/unclear, leave it empty and add the field name to uncertain_fields.
- Return ONLY compact valid JSON with no markdown:
{"expenses":[{"merchant_name":"","date":"YYYY-MM-DD","total_amount":0,"subtotal":0,"discount":0,"service_charge":0,"tax":0,"tip":0,"currency":"HKD","category":"other","items":[{"name":"","quantity":1,"unit_price":0,"total_price":0}],"type":"expense","income_category":"other","statement_account":"unknown","statement_direction":"unknown","is_refund":false,"is_warranty":false,"warranty_months":0,"confidence":"high","uncertain_fields":[]}]}`;

export async function POST(request: Request) {
  try {
    const token = request.headers.get("x-rt-token");
    if (!verifySameOrigin(request) || !verifyApiToken(token)) {
      return NextResponse.json(
        { success: false, error: "Invalid or expired request token. Please refresh." },
        { status: 403 }
      );
    }

    const config = resolveVisionProvider();
    if (!config || !config.apiKey) {
      return NextResponse.json(
        { success: false, error: "No vision API key configured on server." },
        { status: 500 }
      );
    }

    const body = await request.json();
    const imageBase64 =
      typeof body?.imageBase64 === "string" ? body.imageBase64 : "";

    if (imageBase64.length > 4_000_000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
      return NextResponse.json(
        { success: false, error: "Invalid or missing receipt image." },
        { status: 400 }
      );
    }

    const rateLimited = await checkRateLimit(request, {
      keyPrefix: "receipt-extract",
      limit: 30,
      windowMs: 10 * 60 * 1000,
    });
    if (rateLimited) return rateLimited;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 18000);

    const requestBody: Record<string, unknown> = {
      model: config.model,
      temperature: 0,
      max_tokens: 4096,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: imageBase64 } },
            {
              type: "text",
              text: `Extract all expenses as compact JSON. Reference date: ${getTodayISO()}.`,
            },
          ],
        },
      ],
    };

    if (config.provider === "deepseek") {
      requestBody.thinking = { type: "disabled" };
      requestBody.response_format = { type: "json_object" };
    } else {
      requestBody.enable_thinking = false;
    }

    const apiRes = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(requestBody),
    }).finally(() => clearTimeout(timeoutId));

    const apiJson = await apiRes.json();
    if (!apiRes.ok) {
      return NextResponse.json(
        {
          success: false,
          error:
            apiJson?.error?.message || `Vision API error (HTTP ${apiRes.status})`,
        },
        {
          status:
            apiRes.status >= 400 && apiRes.status < 600 ? apiRes.status : 500,
        }
      );
    }

    const rawContent: string = apiJson?.choices?.[0]?.message?.content ?? "";
    let rawParsed: unknown;

    try {
      rawParsed = JSON.parse(extractJsonString(rawContent));
    } catch (parseErr) {
      // Self-repair call: ask model to fix truncated/malformed JSON once
      // A repair is a second billable model call; reserve a second quota unit.
      const repairLimited = await checkRateLimit(request, {keyPrefix: "receipt-repair", limit: 10, windowMs: 600_000});
      if (repairLimited) return repairLimited;
      const repaired = await repairMalformedJson(
        config,
        rawContent.slice(0, 3000),
        parseErr instanceof Error ? parseErr.message : "Invalid JSON"
      );
      if (!repaired) {
        throw new Error("AI output was truncated and could not be repaired.");
      }
      rawParsed = JSON.parse(extractJsonString(repaired));
    }

    let extractedList: ReceiptExtractionResult[] = [];
    if (Array.isArray(rawParsed)) {
      const batch = BatchReceiptExtractionSchema.safeParse({
        expenses: rawParsed,
      });
      if (batch.success) extractedList = batch.data.expenses;
    } else if (
      rawParsed &&
      typeof rawParsed === "object" &&
      "expenses" in rawParsed &&
      Array.isArray((rawParsed as { expenses: unknown }).expenses)
    ) {
      const batch = BatchReceiptExtractionSchema.safeParse(rawParsed);
      if (batch.success) extractedList = batch.data.expenses;
    } else {
      const single = ReceiptExtractionSchema.safeParse(rawParsed);
      if (single.success) extractedList = [single.data];
    }

    if (extractedList.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: "No valid expenses could be extracted from this image.",
        },
        { status: 422 }
      );
    }

    return NextResponse.json({
      success: true,
      promptVersion: PROMPT_VERSION,
      data: {
        expenses: extractedList.map(normalizeExtraction),
      },
    });
  } catch (error) {
    console.error("[/api/receipts/extract] error:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : "Failed to extract receipt.",
      },
      { status: 500 }
    );
  }
}

async function repairMalformedJson(
  config: { provider: string; apiKey: string; baseUrl: string; model: string },
  brokenText: string,
  errorMsg: string
): Promise<string | null> {
  try {
    const body: Record<string, unknown> = {
      model: config.model,
      temperature: 0,
      max_tokens: 2048,
      messages: [
        {
          role: "system",
          content:
            "Fix the truncated or malformed JSON into valid JSON matching {\"expenses\":[...]}. Drop any incomplete trailing item. Output ONLY valid JSON.",
        },
        {
          role: "user",
          content: `Error: ${errorMsg}\nBroken JSON:\n${brokenText}`,
        },
      ],
    };
    if (config.provider === "deepseek") {
      body.thinking = { type: "disabled" };
      body.response_format = { type: "json_object" };
    } else {
      body.enable_thinking = false;
    }

    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(7_000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.choices?.[0]?.message?.content ?? null;
  } catch {
    return null;
  }
}

function normalizeExtraction(
  item: ReceiptExtractionResult
): ReceiptExtractionResult {
  const uncertain = new Set(item.uncertain_fields);
  const date = item.date || getTodayISO();

  if (!item.merchant_name) uncertain.add("merchant_name");
  if (!item.date) uncertain.add("date");
  if (item.total_amount <= 0) uncertain.add("total_amount");

  const items = item.items.map((line) => {
    const qty = line.quantity > 0 ? line.quantity : 1;
    const total =
      line.total_price > 0
        ? line.total_price
        : Number((line.unit_price * qty).toFixed(2));
    const unit =
      line.unit_price > 0
        ? line.unit_price
        : Number((total / qty).toFixed(2));
    return {
      name: line.name,
      quantity: qty,
      unit_price: unit,
      total_price: total,
    };
  });

  const uncertainFields = Array.from(uncertain);
  const confidence =
    uncertainFields.length >= 2 && item.confidence === "high"
      ? "medium"
      : item.confidence;

  return {
    ...item,
    date,
    total_amount: Math.abs(Number(item.total_amount.toFixed(2))),
    items,
    is_warranty: Boolean(item.is_warranty),
    warranty_months: item.is_warranty ? item.warranty_months || 12 : 0,
    confidence,
    uncertain_fields: uncertainFields,
  };
}
