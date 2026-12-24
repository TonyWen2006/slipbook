"use client";

import React, { useMemo, useState } from "react";
import { Users, Scissors, Copy, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  EXPENSE_CATEGORIES,
  formatMoney,
  type Expense,
  type ExpenseCategory,
} from "@/lib/types/expense";
import { localCreateBatchExpenses, localDeleteExpense } from "@/lib/db/dexie";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

interface SplitToolsProps {
  expense: Expense;
  onSplitComplete: () => void;
}

/**
 * V2 AA Split & Multi-Category Split tools inside Expense Detail Drawer.
 */
export function SplitTools({ expense, onSplitComplete }: SplitToolsProps) {
  const { t, lang } = useI18n();
  const { userId, cloudSyncEnabled } = useLocalApp();

  const [mode, setMode] = useState<"none" | "aa" | "category">("none");

  // AA Split state
  const [selectedIndices, setSelectedIndices] = useState<number[]>(() =>
    expense.items.map((_, i) => i)
  );
  const [peopleCount, setPeopleCount] = useState(2);
  const [copied, setCopied] = useState(false);

  // Category Split state
  const [itemCategories, setItemCategories] = useState<Record<number, ExpenseCategory>>(
    () => {
      const init: Record<number, ExpenseCategory> = {};
      expense.items.forEach((_, i) => {
        init[i] = expense.category;
      });
      return init;
    }
  );
  const [splitting, setSplitting] = useState(false);
  const [splitError, setSplitError] = useState<string | null>(null);

  const selectedSubtotal = useMemo(() => {
    if (expense.items.length === 0) return expense.total_amount;
    return selectedIndices.reduce(
      (sum, idx) => sum + (expense.items[idx]?.total_price ?? 0),
      0
    );
  }, [expense, selectedIndices]);

  const perPerson = peopleCount > 0 ? selectedSubtotal / peopleCount : 0;

  const toggleIndex = (idx: number) => {
    setSelectedIndices((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx]
    );
  };

  const handleCopyAA = async () => {
    const lines = [
      `${expense.merchant_name} (${expense.transaction_date})`,
      ...selectedIndices.map((idx) => {
        const it = expense.items[idx];
        return it
          ? `- ${it.name} x${it.quantity}: ${formatMoney(it.total_price, expense.currency)}`
          : "";
      }),
      `---`,
      `${lang === "en" ? "Subtotal" : "合计"}: ${formatMoney(selectedSubtotal, expense.currency)}`,
      `${lang === "en" ? `Split (${peopleCount} people)` : `AA（${peopleCount} 人）`}: ${formatMoney(perPerson, expense.currency)} / ${lang === "en" ? "person" : "人"}`,
    ].filter(Boolean);

    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSplitByCategory = async () => {
    if (expense.items.length < 2) return;
    const grouped = new Map<ExpenseCategory, typeof expense.items>();
    expense.items.forEach((item, idx) => {
      const cat = itemCategories[idx] ?? expense.category;
      const arr = grouped.get(cat) ?? [];
      arr.push(item);
      grouped.set(cat, arr);
    });

    if (grouped.size < 2) {
      setSplitError(
        lang === "en"
          ? "Assign at least 2 different categories to split."
          : "请至少为明细指定 2 个不同的分类后再拆分。"
      );
      return;
    }
    setSplitError(null);

    setSplitting(true);
    try {
      const newInputs = Array.from(grouped.entries()).map(([cat, items]) => ({
        merchant_name: expense.merchant_name,
        transaction_date: expense.transaction_date,
        total_amount: Number(
          items.reduce((s, it) => s + it.total_price, 0).toFixed(2)
        ),
        currency: expense.currency,
        category: cat,
        items,
        notes: expense.notes
          ? `${expense.notes} (split)`
          : `Split from ${expense.merchant_name}`,
        tags: expense.tags,
        is_warranty: expense.is_warranty,
        warranty_months: expense.warranty_months,
        is_recurring: expense.is_recurring,
        status: "confirmed" as const,
      }));

      await localCreateBatchExpenses(newInputs, {
        userId,
        cloudSyncEnabled,
      });
      await localDeleteExpense(expense.id, cloudSyncEnabled);
      onSplitComplete();
    } finally {
      setSplitting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3 bg-secondary/30">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={mode === "aa" ? "default" : "outline"}
          onClick={() => setMode(mode === "aa" ? "none" : "aa")}
          className="h-8 gap-1.5 text-xs"
        >
          <Users className="h-3.5 w-3.5" />
          {lang === "en" ? "AA Split" : "AA 分账"}
        </Button>

        {expense.items.length >= 2 && (
          <Button
            type="button"
            size="sm"
            variant={mode === "category" ? "default" : "outline"}
            onClick={() => setMode(mode === "category" ? "none" : "category")}
            className="h-8 gap-1.5 text-xs"
          >
            <Scissors className="h-3.5 w-3.5" />
            {lang === "en" ? "Split Categories" : "按明细拆分类"}
          </Button>
        )}
      </div>

      {mode === "aa" && (
        <div className="space-y-3 pt-1">
          {expense.items.length > 0 && (
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {expense.items.map((it, idx) => (
                <label
                  key={idx}
                  className="flex items-center justify-between gap-2 rounded border border-border bg-background px-2.5 py-1.5 text-xs cursor-pointer"
                >
                  <span className="flex items-center gap-2 truncate">
                    <input
                      type="checkbox"
                      checked={selectedIndices.includes(idx)}
                      onChange={() => toggleIndex(idx)}
                      className="accent-black"
                    />
                    <span className="truncate">{it.name}</span>
                  </span>
                  <span className="font-mono shrink-0">
                    {formatMoney(it.total_price, expense.currency)}
                  </span>
                </label>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">
                {lang === "en" ? "People:" : "人数："}
              </span>
              <Input
                type="number"
                min={1}
                max={50}
                value={peopleCount}
                onChange={(e) => setPeopleCount(Math.max(1, Number(e.target.value) || 1))}
                className="h-7 w-16 font-mono text-xs"
              />
            </div>

            <div className="text-right">
              <p className="text-muted-foreground">
                {lang === "en" ? "Per person" : "每人应付"}
              </p>
              <p className="font-mono text-sm font-bold">
                {formatMoney(perPerson, expense.currency)}
              </p>
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleCopyAA()}
            className="w-full h-8 gap-1.5 text-xs"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied
              ? lang === "en"
                ? "Copied summary!"
                : "已复制分账清单！"
              : lang === "en"
                ? "Copy AA Summary"
                : "一键复制 AA 文本清单"}
          </Button>
        </div>
      )}

      {mode === "category" && (
        <div className="space-y-2.5 pt-1">
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {expense.items.map((it, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between gap-2 rounded border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{it.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {formatMoney(it.total_price, expense.currency)}
                  </p>
                </div>
                <Select
                  value={itemCategories[idx] ?? expense.category}
                  onValueChange={(v) =>
                    setItemCategories((prev) => ({
                      ...prev,
                      [idx]: v as ExpenseCategory,
                    }))
                  }
                >
                  <SelectTrigger className="h-7 w-28 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPENSE_CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {t.categories[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>

          {splitError && (
            <p className="text-xs text-destructive">{splitError}</p>
          )}

          <Button
            type="button"
            size="sm"
            onClick={() => void handleSplitByCategory()}
            disabled={splitting}
            className="w-full h-8 text-xs"
          >
            {splitting
              ? lang === "en"
                ? "Splitting..."
                : "拆分中..."
              : lang === "en"
                ? "Confirm Split into Separate Expenses"
                : "确认拆分为多笔不同分类账单"}
          </Button>
        </div>
      )}
    </div>
  );
}
