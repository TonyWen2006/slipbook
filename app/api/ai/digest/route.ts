import { NextResponse } from "next/server";
import { resolveTextProvider } from "@/lib/ai-provider";
import { verifyApiToken, verifySameOrigin } from "@/lib/api-token";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * V3 AI Weekly / Monthly Digest:
 * All math is computed deterministically on the client; LLM only polishes
 * the compact summary JSON into 2–3 crisp, actionable sentences.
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
    const summary = body?.summary ?? {};
    if (JSON.stringify(summary).length > 30_000) return NextResponse.json({success: false, error: "Summary too large."}, {status: 400});
    const lang = body?.lang === "en" ? "en" : "zh";
    const periodType = body?.periodType === "monthly" ? "monthly" : "weekly";

    const rateLimited = await checkRateLimit(request, {
      keyPrefix: "ai-digest",
      limit: 20,
      windowMs: 10 * 60 * 1000,
    });
    if (rateLimited) return rateLimited;

    const requestBody: Record<string, unknown> = {
      model: config.model,
      temperature: 0.3,
      max_tokens: 300,
      messages: [
        {
          role: "system",
          content:
            lang === "en"
              ? `Write a minimalist 2–3 sentence ${periodType} spending digest from the exact JSON stats. Highlight: period-over-period change, top merchant/category, and any notable or unusually large expense. Plain text only, no markdown headers.`
              : `根据精确的消费统计 JSON，写一段极简克制的 2–3 句中文${periodType === "monthly" ? "月报" : "周报"}洞察：包含环比变化、最高频商家/最大分类、以及单笔异常或大额提醒。纯文本输出，不要用标题符号。`,
        },
        {
          role: "user",
          content: JSON.stringify(summary),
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
        { success: false, error: json?.error?.message || "Digest failed" },
        { status: 500 }
      );
    }

    const insight = String(json?.choices?.[0]?.message?.content ?? "").trim();
    return NextResponse.json({ success: true, insight });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Digest generation failed",
      },
      { status: 500 }
    );
  }
}
