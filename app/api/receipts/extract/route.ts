import { NextResponse } from "next/server";
import { resolveVisionProvider } from "@/lib/ai-provider";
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

import { aiFailure, parseModelJson, readRequestJson, requestAIContent } from "@/lib/ai-response";

export const runtime = "nodejs";
export const maxDuration = 30;
export const PROMPT_VERSION = "v2.5";

const SYSTEM_PROMPT = `You are a fast, high-precision receipt and billing-statement extractor.
The image may be EITHER:
1) A single paper/digital receipt (extract 1 expense with its line items), OR
2) A multi-transaction list / statement screenshot (e.g. Octopus 八達通, Alipay, WeChat Pay, Apple Pay, Bank statement — extract all visible transaction rows).

Rules:
- Include income, expense, refund and own-account transfers. Set "type" to "income" for actual earnings, gifts or other receipts, "refund" for returned spending, "transfer" for explicit own-account transfers/top-ups, and "expense" for purchases.
- Do not infer ownership from a generic transfer. If direction or type is uncertain, add "type" to uncertain_fields and leave confidence low; user checks it. Use positive amounts. For income set income_category to salary, bonus, freelance, scholarship, allowance, gift, investment or other.
- Independently preserve the original signed direction relative to the account shown on the screenshot: statement_direction "in" for plus/credit received, "out" for minus/debit paid, "unknown" if unclear. Detect statement_account from the document itself: octopus, alipay, wechat, bank, credit, cash, unknown. Use the same account hint for each row on a single account statement. Never infer the other account from a generic transfer. On Octopus transaction history a green +1000 "八達通轉賬" is IN to Octopus (transfer, not income); a negative transfer is OUT. Do not reverse directions. If account or sign is unclear mark the field uncertain.
- Legacy is_refund is true only for refunds.
- For multi-transaction statement lists, keep "items": [] (do not duplicate merchant name into items).
- For a single itemized receipt, extract line items cleanly AND include optional numeric "subtotal", "discount", "service_charge", "tax", "tip" if shown on the receipt so totals can be audited.
- Supported currencies: ${CURRENCIES.join(", ")} (default "HKD" for Hong Kong merchants/Octopus, "CNY" for Mainland China).
- Supported categories: ${EXPENSE_CATEGORIES.join(", ")}.
- Set "is_warranty": true ONLY if an actual warranty is explicitly documented. Extract the documented warranty_months; if unknown set 0 and mark warranty_months uncertain. Never assume a 12-month warranty.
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

    const body = await readRequestJson(request);
    const statementPage = body.statementPage === true;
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

    const requestBody: Record<string, unknown> = {
      model: config.model,
      temperature: 0,
      max_tokens: 4096,
      messages: [
        { role: "system", content: SYSTEM_PROMPT + (statementPage ? "\nThis is ONE page of an account statement. Return every actual transaction row, including repeated rows; never include balances, statement totals, or headers as transactions. If and only if the page contains no transactions, return {\"expenses\":[],\"no_transactions\":true}. If the page is unreadable, never claim no_transactions. If all rows cannot fit in the output, return {\"incomplete\":true,\"expenses\":[]} rather than returning a partial list." : "") },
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

    const rawContent = await requestAIContent(config, requestBody, 20_000);
    // Never repair a truncated statement by silently discarding rows.
    const rawParsed = parseModelJson(rawContent);

    if(statementPage && rawParsed && typeof rawParsed==="object" && "incomplete" in rawParsed && rawParsed.incomplete===true) return NextResponse.json({success:false,error:"Page contains too many transactions. Use CSV or split the page."},{status:422});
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

    const noTransactions = statementPage && rawParsed && typeof rawParsed === "object" && "no_transactions" in rawParsed && rawParsed.no_transactions === true && "expenses" in rawParsed && Array.isArray(rawParsed.expenses) && rawParsed.expenses.length === 0;
    if (extractedList.length === 0 && !noTransactions) {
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
        ...(noTransactions ? {noTransactions:true} : {}),
      },
    });
  } catch (error) {
    const failure = aiFailure(error);
    return NextResponse.json({success:false,error:failure.error},{status:failure.status});
  }
}

function normalizeExtraction(
  item: ReceiptExtractionResult
): ReceiptExtractionResult {
  const uncertain = new Set(item.uncertain_fields);
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isFinite(Date.parse(item.date)) && new Date(item.date).toISOString().slice(0, 10) === item.date;
  const date = validDate ? item.date : getTodayISO();

  if (!item.merchant_name) uncertain.add("merchant_name");
  if (!validDate) uncertain.add("date");
  if (item.is_warranty && !item.warranty_months) uncertain.add("warranty_months");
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
    warranty_months: item.is_warranty ? item.warranty_months : 0,
    confidence,
    uncertain_fields: uncertainFields,
  };
}
