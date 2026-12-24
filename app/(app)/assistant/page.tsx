"use client";

import React, { useState } from "react";
import { Send, MessageSquareText, Loader2, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { db } from "@/lib/db/dexie";
import { fetchAiEndpoint } from "@/lib/api-client";
import { netReportingAmount, reportingAmount } from "@/lib/ledger-money";
import {
  CATEGORY_BADGE_STYLES,
  formatMoney,
  type Expense,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";
import { cn } from "@/lib/utils";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  matchedExpenses?: Expense[];
}

interface QueryFilter {
  dateFrom?: string | null;
  dateTo?: string | null;
  category?: string | null;
  merchant?: string | null;
  keyword?: string | null;
  sortBy?: "date_desc" | "amount_desc" | "amount_asc";
  limit?: number;
}

export default function AssistantPage() {
  const { t, lang } = useI18n();
  const { primaryCurrency, rates, isOnline, activeLedgerId, userId } = useLocalApp();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  const suggestions =
    lang === "en"
      ? [
          "How much did I spend on food this month?",
          "What was my largest single expense?",
          "How much have I spent at McDonald's?",
        ]
      : [
          "我这个月餐饮一共花了多少钱？",
          "我最大的一笔支出是哪天、花了多少？",
          "我在麦当劳一共花了多少钱？",
        ];

  const handleAsk = async (questionText: string) => {
    const q = questionText.trim();
    if (!q || loading) return;

    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role: "user", content: q },
    ]);
    setInput("");
    setLoading(true);

    try {
      if (!isOnline) {
        throw new Error(
          lang === "en"
            ? "Querying requires an internet connection."
            : "查账功能需要联网使用。"
        );
      }

      const planRes = await fetchAiEndpoint("/api/ai/chat", {
        mode: "plan",
        question: q,
        lang,
      });
      const planJson = await planRes.json();
      if (!planRes.ok || !planJson.success) {
        throw new Error(planJson.error || "Query failed");
      }

      const filter: QueryFilter = planJson.filter ?? {};
      const all = await db.expenses
        .filter(
          (e) =>
            !e.is_deleted && e.status === "confirmed" && (e.type ?? "expense") !== "income" && e.type !== "transfer" &&
            (e.user_id === "local" || e.user_id === userId) && (e.ledger_id || "local-default") === activeLedgerId
        )
        .toArray();

      let matched = all.filter((e) => {
        if (filter.dateFrom && e.transaction_date < filter.dateFrom) return false;
        if (filter.dateTo && e.transaction_date > filter.dateTo) return false;
        if (filter.category && e.category !== filter.category) return false;
        if (
          filter.merchant &&
          !e.merchant_name
            .toLowerCase()
            .includes(filter.merchant.toLowerCase())
        ) {
          return false;
        }
        if (filter.keyword) {
          const kw = filter.keyword.toLowerCase();
          const hit =
            e.merchant_name.toLowerCase().includes(kw) ||
            e.notes.toLowerCase().includes(kw) ||
            e.tags.some((tg) => tg.toLowerCase().includes(kw)) ||
            e.items.some((it) => it.name.toLowerCase().includes(kw));
          if (!hit) return false;
        }
        return true;
      });

      const sortBy = filter.sortBy || "date_desc";
      matched = matched.sort((a, b) => {
        if (sortBy === "amount_desc") {
          return (
            reportingAmount(b, primaryCurrency, rates) -
            reportingAmount(a, primaryCurrency, rates)
          );
        }
        if (sortBy === "amount_asc") {
          return (
            reportingAmount(a, primaryCurrency, rates) -
            reportingAmount(b, primaryCurrency, rates)
          );
        }
        return b.transaction_date.localeCompare(a.transaction_date);
      });

      const totalConverted = Number(
        matched
          .reduce(
            (sum, e) =>
              sum +
              netReportingAmount(e, primaryCurrency, rates),
            0
          )
          .toFixed(2)
      );

      const topList = matched.slice(0, Math.min(filter.limit || 10, 10));

      const stats = {
        appliedFilter: filter,
        primaryCurrency,
        totalMatchedCount: matched.length,
        totalAmountConverted: totalConverted,
        topExpenses: topList.map((e) => ({
          merchant: e.merchant_name,
          date: e.transaction_date,
          amount: e.total_amount,
          currency: e.currency,
          category: e.category,
          type: e.type ?? "expense",
        })),
      };

      const ansRes = await fetchAiEndpoint("/api/ai/chat", {
        mode: "answer",
        question: q,
        stats,
        lang,
      });
      const ansJson = await ansRes.json();
      if (!ansRes.ok || !ansJson.success) {
        throw new Error(ansJson.error || "Failed to generate reply");
      }

      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: ansJson.reply,
          matchedExpenses: topList.slice(0, 5),
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content:
            err instanceof Error
              ? err.message
              : "Something went wrong. Please try again.",
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-secondary text-foreground">
            <MessageSquareText className="h-4.5 w-4.5" />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {lang === "en" ? "Ask Your Ledger" : "查账"}
            </h1>
            <p className="text-xs text-muted-foreground">
              {lang === "en"
                ? "Ask questions in plain language to search and summarize your local records."
                : "输入你想查的账单问题，在本地账单中检索并汇总结果。"}
            </p>
          </div>
        </div>
      </div>

      {messages.length === 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => void handleAsk(s)}
              className="group flex flex-col justify-between gap-2 rounded-2xl border border-border/80 bg-card p-3.5 text-left text-xs leading-relaxed shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:border-foreground/30 hover:bg-secondary/40 transition-all"
            >
              <span className="text-foreground/90 font-medium">{s}</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground group-hover:text-foreground self-end transition-colors" />
            </button>
          ))}
        </div>
      )}

      <div className="space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={cn(
              "space-y-2",
              msg.role === "user" ? "flex justify-end" : ""
            )}
          >
            <div
              className={cn(
                "rounded-2xl px-4 py-3 text-sm leading-relaxed max-w-[88%]",
                msg.role === "user"
                  ? "bg-primary text-primary-foreground rounded-br-md"
                  : "border border-border/80 bg-card text-foreground rounded-bl-md shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
              )}
            >
              {msg.content}
            </div>

            {msg.matchedExpenses && msg.matchedExpenses.length > 0 && (
              <div className="space-y-1.5 pl-1">
                {msg.matchedExpenses.map((e) => (
                  <Card key={e.id} className="py-2.5 px-4 rounded-xl">
                    <CardContent className="flex items-center justify-between gap-2 p-0 text-xs">
                      <div className="min-w-0 flex items-center gap-2">
                        <span className="font-medium truncate">
                          {e.merchant_name}
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[10px]",
                            CATEGORY_BADGE_STYLES[e.category]
                          )}
                        >
                          {t.categories[e.category]}
                        </Badge>
                        <span className="font-mono text-muted-foreground">
                          {e.transaction_date}
                        </span>
                      </div>
                      <span className="font-mono font-semibold shrink-0">
                        {formatMoney(e.total_amount, e.currency)}
                      </span>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="inline-flex items-center gap-2 rounded-2xl border border-border/80 bg-card px-4 py-2.5 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {lang === "en" ? "Searching local records..." : "正在检索本地账单..."}
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleAsk(input);
        }}
        className="flex items-center gap-2 rounded-2xl border border-border/80 bg-card p-1.5 shadow-[0_2px_8px_rgba(0,0,0,0.04)]"
      >
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            lang === "en"
              ? "Ask about your spending..."
              : "输入你想查的账单问题..."
          }
          disabled={loading}
          className="h-10 flex-1 border-0 bg-transparent shadow-none focus-visible:ring-0"
        />
        <Button
          type="submit"
          disabled={loading || !input.trim()}
          className="h-10 w-10 rounded-xl p-0 shrink-0"
        >
          <Send className="h-4 w-4" />
        </Button>
      </form>
    </div>
  );
}
