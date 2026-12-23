"use client";

import React, { useRef, useState } from "react";
import { Mic, MicOff, Sparkles, Loader2, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { localCreateExpense } from "@/lib/db/dexie";
import { formatMoney } from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

/**
 * V3 One-Sentence / Voice Quick Log bar ("午饭 45", "Starbucks 38 HKD").
 */
export function QuickVoiceLog({ onLogged }: { onLogged?: () => void }) {
  const { lang } = useI18n();
  const { primaryCurrency, userId, cloudSyncEnabled, isOnline } = useLocalApp();

  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionInstance | null>(null);

  const toggleVoice = () => {
    if (listening && recRef.current) {
      recRef.current.stop();
      setListening(false);
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setError(
        lang === "en"
          ? "Browser voice input is not supported here. Type your expense instead."
          : "当前浏览器不支持语音识别，请直接输入文字（如：午饭 45）。"
      );
      return;
    }

    const rec: SpeechRecognitionInstance = new SpeechRec();
    rec.lang = lang === "en" ? "en-US" : "zh-CN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const spoken = e.results?.[0]?.[0]?.transcript ?? "";
      if (spoken) setText(spoken);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);

    recRef.current = rec;
    setError(null);
    setListening(true);
    rec.start();
  };

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;

    setLoading(true);
    setError(null);
    setFeedback(null);

    try {
      if (!isOnline) {
        // Offline regex fallback: extract first number + rest as merchant
        const numMatch = trimmed.match(/(\d+(?:\.\d{1,2})?)/);
        if (!numMatch) {
          throw new Error(
            lang === "en"
              ? "Offline mode needs a number (e.g. Lunch 45)."
              : "离线模式下请包含金额数字（如：午饭 45）。"
          );
        }
        const amt = Number(numMatch[1]);
        const merchant =
          trimmed.replace(numMatch[0], "").trim() ||
          (lang === "en" ? "Quick Expense" : "快速记账");

        await localCreateExpense(
          {
            merchant_name: merchant,
            transaction_date: new Date().toISOString().slice(0, 10),
            total_amount: amt,
            currency: primaryCurrency,
            category: "other",
            items: [],
            notes: trimmed,
            tags: ["quick-log"],
            status: "confirmed",
          },
          { userId, cloudSyncEnabled }
        );
        setFeedback(
          `${merchant} · ${formatMoney(amt, primaryCurrency)}`
        );
        setText("");
        onLogged?.();
        return;
      }

      const res = await fetch("/api/ai/quick-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: trimmed,
          defaultCurrency: primaryCurrency,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to parse");
      }

      const d = json.data;
      await localCreateExpense(
        {
          merchant_name: d.merchant_name,
          transaction_date: d.date,
          total_amount: d.total_amount,
          currency: d.currency,
          category: d.category,
          items: [],
          notes: d.notes || "",
          tags: Array.isArray(d.tags) ? d.tags : [],
          status: "confirmed",
        },
        { userId, cloudSyncEnabled }
      );

      setFeedback(
        `${d.merchant_name} · ${formatMoney(d.total_amount, d.currency)}`
      );
      setText("");
      onLogged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Quick log failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-border bg-card p-3.5 space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
        <span>
          {lang === "en"
            ? "One-sentence / Voice Quick Log"
            : "一句话 / 语音极速记账"}
        </span>
      </div>

      <form onSubmit={handleQuickSubmit} className="flex gap-2">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            lang === "en"
              ? 'e.g. "Coffee 38 HKD" or "Lunch 45"'
              : "例如：“午饭 45” 或 “星巴克咖啡 38 港币”"
          }
          disabled={loading}
          className="h-9 flex-1 text-sm"
        />
        <Button
          type="button"
          variant={listening ? "destructive" : "outline"}
          size="icon"
          onClick={toggleVoice}
          disabled={loading}
          title={lang === "en" ? "Voice input" : "语音输入"}
          className="h-9 w-9 shrink-0"
        >
          {listening ? (
            <MicOff className="h-4 w-4" />
          ) : (
            <Mic className="h-4 w-4" />
          )}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={loading || !text.trim()}
          className="h-9 px-3 shrink-0"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : lang === "en" ? (
            "Log"
          ) : (
            "秒记"
          )}
        </Button>
      </form>

      {feedback && (
        <p className="inline-flex items-center gap-1 text-xs text-emerald-700 font-medium">
          <Check className="h-3.5 w-3.5" />
          {lang === "en" ? "Saved: " : "已秒记："}
          {feedback}
        </p>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
