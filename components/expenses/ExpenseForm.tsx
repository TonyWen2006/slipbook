"use client";

import React, { useState } from "react";
import { Plus, Trash2, AlertCircle, Loader2, ShieldCheck, Repeat } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CURRENCIES,
  EXPENSE_CATEGORIES,
  getTodayISO,
  type Currency,
  type ExpenseCategory,
  type ExpenseItem,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface ExpenseFormValues {
  merchant_name: string;
  transaction_date: string;
  total_amount: number;
  currency: Currency;
  category: ExpenseCategory;
  items: ExpenseItem[];
  notes: string;
  tags: string[];
  is_warranty?: boolean;
  warranty_months?: number;
  is_recurring?: boolean;
}

interface ExpenseFormProps {
  initialValues?: Partial<ExpenseFormValues>;
  uncertainFields?: string[];
  submitLabel: string;
  isSubmitting?: boolean;
  onSubmit: (values: ExpenseFormValues) => Promise<void> | void;
  extraActions?: React.ReactNode;
}

export function ExpenseForm({
  initialValues,
  uncertainFields = [],
  submitLabel,
  isSubmitting = false,
  onSubmit,
  extraActions,
}: ExpenseFormProps) {
  const { t, lang } = useI18n();

  const [merchantName, setMerchantName] = useState(
    initialValues?.merchant_name ?? ""
  );
  const [transactionDate, setTransactionDate] = useState(
    initialValues?.transaction_date || getTodayISO()
  );
  const [totalAmount, setTotalAmount] = useState(
    initialValues?.total_amount !== undefined && initialValues.total_amount > 0
      ? String(initialValues.total_amount)
      : ""
  );
  const [currency, setCurrency] = useState<Currency>(
    initialValues?.currency ?? "HKD"
  );
  const [category, setCategory] = useState<ExpenseCategory>(
    initialValues?.category ?? "other"
  );
  const [items, setItems] = useState<ExpenseItem[]>(
    initialValues?.items ?? []
  );
  const [notes, setNotes] = useState(initialValues?.notes ?? "");
  const [tagsInput, setTagsInput] = useState(
    (initialValues?.tags ?? []).join(", ")
  );
  const [isWarranty, setIsWarranty] = useState(
    Boolean(initialValues?.is_warranty)
  );
  const [warrantyMonths, setWarrantyMonths] = useState(
    initialValues?.warranty_months || 12
  );
  const [isRecurring, setIsRecurring] = useState(
    Boolean(initialValues?.is_recurring)
  );
  const [error, setError] = useState<string | null>(null);

  const isUncertain = (field: string) => uncertainFields.includes(field);
  const highlightClass = (field: string) =>
    isUncertain(field)
      ? "border-neutral-900 ring-1 ring-neutral-900 bg-neutral-50 dark:border-neutral-200 dark:ring-neutral-200 dark:bg-neutral-900"
      : "";

  const handleAddItem = () => {
    setItems((prev) => [
      ...prev,
      { name: "", quantity: 1, unit_price: 0, total_price: 0 },
    ]);
  };

  const handleUpdateItem = (index: number, patch: Partial<ExpenseItem>) => {
    setItems((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const next = { ...item, ...patch };
        if ("quantity" in patch || "unit_price" in patch) {
          next.total_price = Number(
            ((next.quantity || 1) * (next.unit_price || 0)).toFixed(2)
          );
        }
        return next;
      })
    );
  };

  const handleRemoveItem = (index: number) => {
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedMerchant = merchantName.trim();
    if (!trimmedMerchant) {
      setError(t.form.requiredMerchant);
      return;
    }

    const parsedAmount = Number(totalAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError(t.form.requiredAmount);
      return;
    }

    const cleanedItems = items
      .filter((item) => item.name.trim().length > 0)
      .map((item) => {
        const qty = Number(item.quantity) > 0 ? Number(item.quantity) : 1;
        const unit = Math.max(0, Number(item.unit_price) || 0);
        const total =
          Number(item.total_price) > 0
            ? Number(item.total_price)
            : Number((qty * unit).toFixed(2));
        return {
          name: item.name.trim(),
          quantity: qty,
          unit_price: unit,
          total_price: total,
        };
      });

    const parsedTags = tagsInput
      .split(/[,，]/)
      .map((s) => s.trim().replace(/^#/, ""))
      .filter(Boolean);

    await onSubmit({
      merchant_name: trimmedMerchant,
      transaction_date: transactionDate || getTodayISO(),
      total_amount: Number(parsedAmount.toFixed(2)),
      currency,
      category,
      items: cleanedItems,
      notes: notes.trim(),
      tags: Array.from(new Set(parsedTags)),
      is_warranty: isWarranty,
      warranty_months: isWarranty ? warrantyMonths : 0,
      is_recurring: isRecurring,
    });
  };

  return (
    <form onSubmit={handleFormSubmit} className="space-y-5">
      {uncertainFields.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-lg border border-neutral-900 bg-neutral-50 p-3 text-xs dark:border-neutral-200 dark:bg-neutral-900">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">{t.scan.lowConfidenceTitle}</p>
            <p className="text-muted-foreground mt-0.5">
              {t.scan.lowConfidenceDesc}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {/* Merchant */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="merchant_name">{t.form.merchant}</Label>
          {isUncertain("merchant_name") && (
            <Badge variant="warning">{t.form.uncertainBadge}</Badge>
          )}
        </div>
        <Input
          id="merchant_name"
          value={merchantName}
          onChange={(e) => setMerchantName(e.target.value)}
          placeholder={t.form.merchantPlaceholder}
          className={cn(highlightClass("merchant_name"))}
          disabled={isSubmitting}
        />
      </div>

      {/* Amount + Currency */}
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="total_amount">{t.form.amount}</Label>
            {isUncertain("total_amount") && (
              <Badge variant="warning">{t.form.uncertainBadge}</Badge>
            )}
          </div>
          <Input
            id="total_amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            value={totalAmount}
            onChange={(e) => setTotalAmount(e.target.value)}
            placeholder="0.00"
            className={cn("font-mono text-base", highlightClass("total_amount"))}
            disabled={isSubmitting}
          />
        </div>

        <div className="space-y-1.5">
          <Label>{t.form.currency}</Label>
          <Select
            value={currency}
            onValueChange={(v) => setCurrency(v as Currency)}
            disabled={isSubmitting}
          >
            <SelectTrigger className={cn("w-full", highlightClass("currency"))}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CURRENCIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Date + Category */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="transaction_date">{t.form.date}</Label>
            {isUncertain("date") && (
              <Badge variant="warning">{t.form.uncertainBadge}</Badge>
            )}
          </div>
          <Input
            id="transaction_date"
            type="date"
            value={transactionDate}
            onChange={(e) => setTransactionDate(e.target.value)}
            className={cn(highlightClass("date"))}
            disabled={isSubmitting}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label>{t.form.category}</Label>
            {isUncertain("category") && (
              <Badge variant="warning">{t.form.uncertainBadge}</Badge>
            )}
          </div>
          <Select
            value={category}
            onValueChange={(v) => setCategory(v as ExpenseCategory)}
            disabled={isSubmitting}
          >
            <SelectTrigger className={cn("w-full", highlightClass("category"))}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXPENSE_CATEGORIES.map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {t.categories[cat]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Line Items */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{t.form.items}</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleAddItem}
            disabled={isSubmitting}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.form.addItem}
          </Button>
        </div>

        {items.length === 0 ? (
          <p className="rounded-md border border-dashed border-border py-3 text-center text-xs text-muted-foreground">
            {t.form.noItems}
          </p>
        ) : (
          <div className="space-y-2">
            {items.map((item, idx) => (
              <div
                key={idx}
                className="grid grid-cols-12 items-center gap-1.5 rounded-md border border-border p-2"
              >
                <Input
                  value={item.name}
                  onChange={(e) =>
                    handleUpdateItem(idx, { name: e.target.value })
                  }
                  placeholder={t.form.itemName}
                  className="col-span-5 h-8 text-xs"
                  disabled={isSubmitting}
                />
                <Input
                  type="number"
                  step="1"
                  min="1"
                  value={item.quantity}
                  onChange={(e) =>
                    handleUpdateItem(idx, {
                      quantity: Number(e.target.value) || 1,
                    })
                  }
                  placeholder={t.form.qty}
                  className="col-span-2 h-8 text-xs font-mono"
                  disabled={isSubmitting}
                />
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={item.total_price}
                  onChange={(e) => {
                    const total = Number(e.target.value) || 0;
                    const qty = item.quantity > 0 ? item.quantity : 1;
                    handleUpdateItem(idx, {
                      total_price: total,
                      unit_price: Number((total / qty).toFixed(2)),
                    });
                  }}
                  placeholder={t.form.totalPrice}
                  className="col-span-4 h-8 text-xs font-mono"
                  disabled={isSubmitting}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => handleRemoveItem(idx)}
                  disabled={isSubmitting}
                  className="col-span-1 h-8 w-8 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* V3 Smart Flags: Warranty Archive & Recurring Subscription */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/40 p-2.5 text-xs">
        <button
          type="button"
          onClick={() => setIsWarranty((v) => !v)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors",
            isWarranty
              ? "border-emerald-300 bg-emerald-50 text-emerald-700"
              : "border-border bg-background text-muted-foreground hover:text-foreground"
          )}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          {lang === "en" ? "Warranty Proof" : "保修凭证"}
        </button>

        {isWarranty && (
          <div className="inline-flex items-center gap-1">
            <Input
              type="number"
              min={1}
              max={120}
              value={warrantyMonths}
              onChange={(e) => setWarrantyMonths(Number(e.target.value) || 12)}
              className="h-7 w-16 font-mono text-xs"
            />
            <span className="text-muted-foreground">
              {lang === "en" ? "mo" : "个月"}
            </span>
          </div>
        )}

        <button
          type="button"
          onClick={() => setIsRecurring((v) => !v)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors",
            isRecurring
              ? "border-indigo-300 bg-indigo-50 text-indigo-700"
              : "border-border bg-background text-muted-foreground hover:text-foreground"
          )}
        >
          <Repeat className="h-3.5 w-3.5" />
          {lang === "en" ? "Recurring" : "周期订阅"}
        </button>
      </div>

      {/* Tags */}
      <div className="space-y-1.5">
        <Label htmlFor="tags">{t.form.tags}</Label>
        <Input
          id="tags"
          value={tagsInput}
          onChange={(e) => setTagsInput(e.target.value)}
          placeholder={t.form.tagsPlaceholder}
          disabled={isSubmitting}
        />
      </div>

      {/* Notes */}
      <div className="space-y-1.5">
        <Label htmlFor="notes">{t.form.notes}</Label>
        <Textarea
          id="notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={t.form.notesPlaceholder}
          rows={2}
          disabled={isSubmitting}
        />
      </div>

      {/* Submit */}
      <div className="flex flex-col sm:flex-row gap-2 pt-2">
        <Button type="submit" disabled={isSubmitting} className="flex-1 h-10">
          {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitLabel}
        </Button>
        {extraActions}
      </div>
    </form>
  );
}
