import { NextResponse } from "next/server";
import { extractJsonString, resolveTextProvider } from "@/lib/ai-provider";
import { verifyApiToken, verifySameOrigin } from "@/lib/api-token";
import { checkRateLimit } from "@/lib/rate-limit";
import { EXPENSE_CATEGORIES, getTodayISO } from "@/lib/types/expense";

export const runtime = "nodejs";

/**
 * V3 Chat with Receipts (Text-to-Filter / Tool Calling architecture):
 * - mode: "plan"   -> AI converts the natural-language question into structured queryExpenses tool args.
 *                     Client executes the exact query & math locally on Dexie (zero LLM math hallucination!).
 * - mode: "answer" -> AI receives ONLY the compact exact aggregation result and writes a crisp reply.
 */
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
    const mode = body?.mode === "answer" ? "answer" : "plan";
    const question =
      typeof body?.question === "string" ? body.question.trim() : "";
    const lang = body?.lang === "en" ? "en" : "zh";

    if (!question || question.length > 2000 || JSON.stringify(body).length > 30_000) {
      return NextResponse.json(
        { success: false, error: "Question is required." },
        { status: 400 }
      );
    }

    const rateLimited = await checkRateLimit(request, {
      keyPrefix: "ai-chat",
      limit: 40,
      windowMs: 10 * 60 * 1000,
    });
    if (rateLimited) return rateLimited;

    if (mode === "plan") {
      const requestBody: Record<string, unknown> = {
        model: config.model,
        temperature: 0,
        max_tokens: 350,
        messages: [
          {
            role: "system",
            content: `You are a Text-to-Filter planner for an expense tracker. Today is ${getTodayISO()}.
Convert the user's question into a JSON filter object for queryExpenses:
{
  "dateFrom": "YYYY-MM-DD" | null,
  "dateTo": "YYYY-MM-DD" | null,
  "category": "${EXPENSE_CATEGORIES.join('" | "')}" | null,
  "merchant": string | null,
  "keyword": string | null,   // matches merchant, notes, tags, or line item name (e.g. "咖啡", "coffee", "牛奶")
  "sortBy": "date_desc" | "amount_desc" | "amount_asc",
  "limit": number             // e.g. 1 if asking for the single largest expense, else 20
}
Return ONLY valid JSON.`,
          },
          { role: "user", content: question },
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
          { success: false, error: json?.error?.message || "Planner failed" },
          { status: 500 }
        );
      }

      const raw = json?.choices?.[0]?.message?.content ?? "{}";
      const filter = JSON.parse(extractJsonString(raw));
      return NextResponse.json({ success: true, filter });
    }

    // mode === "answer"
    const statsJson = body?.stats ?? {};
    const requestBody: Record<string, unknown> = {
      model: config.model,
      temperature: 0.2,
      max_tokens: 350,
      messages: [
        {
          role: "system",
          content:
            lang === "en"
              ? "You are a concise personal finance assistant. Answer the user's question in 1–3 crisp sentences using ONLY the exact numbers provided in the JSON query result. Never invent numbers."
              : "你是一位极简风格的个人财务助手。仅根据提供的精确统计 JSON，用 1–3 句简洁中文回答用户问题，给出精准金额和关键账单，不要编造任何数字。",
        },
        {
          role: "user",
          content: `Question: ${question}\nExact query result JSON: ${JSON.stringify(statsJson)}`,
        },
      ],
    };

    if (config.provider === "deepseek") {
      requestBody.thinking = { type: "disabled" };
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
        { success: false, error: json?.error?.message || "Answer failed" },
        { status: 500 }
      );
    }

    const reply = String(json?.choices?.[0]?.message?.content ?? "").trim();
    return NextResponse.json({ success: true, reply });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Chat failed",
      },
      { status: 500 }
    );
  }
}
