"use client";

import React, { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Plus,
  Trash2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Repeat,
  Wand2,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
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
import { db } from "@/lib/db/dexie";
import { recordManualCategoryOverride } from "@/lib/rules-engine";
import {
  CURRENCIES,
  EXPENSE_CATEGORIES,
  getTodayISO,
  type Currency,
  type ExpenseCategory,
  type ExpenseItem,
  type TransactionType,
} from "@/lib/types/expense";
import { INCOME_CATEGORIES, isIncomeCategoryId, incomeCategoryLabel, safeIncomeCategoryId } from "@/lib/income";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface ExpenseFormValues {
  type?: TransactionType;
  account_id?: string;
  to_account_id?: string | null;
  parent_id?: string | null;
  merchant_name: string;
  transaction_date: string;
  total_amount: number;
  currency: Currency;
  category: ExpenseCategory;
  category_id?: string;
  subcategory_id?: string | null;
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
  compactDefault?: boolean;
  submitLabel: string;
  isSubmitting?: boolean;
  onSubmit: (values: ExpenseFormValues) => Promise<void> | void;
  extraActions?: React.ReactNode;
}

export function ExpenseForm({
  initialValues,
  uncertainFields = [],
  compactDefault = false,
  submitLabel,
  isSubmitting = false,
  onSubmit,
  extraActions,
}: ExpenseFormProps) {
  const { t, lang } = useI18n();
  const [showAdvanced, setShowAdvanced] = useState(!compactDefault || initialValues?.type === "income" || initialValues?.type === "transfer");

  const accounts =
    useLiveQuery(
      () => db.accounts.filter((a) => !a.archived).toArray(),
      []
    ) ?? [];
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? [];

  const [txType, setTxType] = useState<TransactionType>(
    initialValues?.type ?? "expense"
  );
  const [accountId, setAccountId] = useState<string>(
    initialValues?.account_id ?? (initialValues?.type==="transfer"?"":"acc-octopus")
  );
  const [toAccountId, setToAccountId] = useState<string>(
    initialValues?.to_account_id ?? ""
  );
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
  const [incomeId, setIncomeId] = useState(safeIncomeCategoryId(initialValues?.category_id));
  const selectedIncomeId = safeIncomeCategoryId(incomeId);
  const incomeCategories = [...categories.filter(c=>c.kind==="income" && isIncomeCategoryId(c.id) && (!c.archived || c.id===selectedIncomeId)), ...INCOME_CATEGORIES.filter(c=>!categories.some(x=>x.id===c.id && x.kind==="income"))];
  const [subcategoryId, setSubcategoryId] = useState<string>(
    initialValues?.subcategory_id ?? "none"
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
    initialValues?.warranty_months ?? 0
  );
  const [isRecurring, setIsRecurring] = useState(
    Boolean(initialValues?.is_recurring)
  );
  const [learnRulePrompt, setLearnRulePrompt] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const subCategories = categories.filter((c) => c.parent_id === `cat-${category}`);

  const isUncertain = (field: string) => uncertainFields.includes(field);
  const highlightClass = (field: string) =>
    isUncertain(field)
      ? "border-amber-500 ring-1 ring-amber-500 bg-amber-50/40 dark:bg-amber-950/20"
      : "";

  const handleCategoryChange = (next: ExpenseCategory) => {
    setCategory(next);
    setSubcategoryId("none");
    if (merchantName.trim() && next !== initialValues?.category) {
      if (recordManualCategoryOverride(merchantName, next)) {
        setLearnRulePrompt(true);
      }
    }
  };

  const handleCreateLearnedRule = async () => {
    if (!merchantName.trim()) return;
    await db.rules.put({
      id: crypto.randomUUID(),
      name: `${merchantName.trim()} → ${t.categories[category]}`,
      priority: 10,
      enabled: true,
      when: { merchantContains: merchantName.trim() },
      then: {
        category,
        subcategoryId: subcategoryId !== "none" ? subcategoryId : undefined,
      },
      created_at: new Date().toISOString(),
    });
    setLearnRulePrompt(false);
  };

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

    const trimmedMerchant =
      merchantName.trim() ||
      (txType === "transfer" ? (lang === "en" ? "Transfer" : "账户转账") : "");
    if (!trimmedMerchant) {
      setError(t.form.requiredMerchant);
      return;
    }

    const parsedAmount = Number(totalAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError(t.form.requiredAmount);
      return;
    }

    if (txType === "transfer" && (!accountId || !toAccountId || accountId === toAccountId)) {
      setError(lang === "en" ? "Select two different accounts." : "请选择两个不同的转账账户。");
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
      type: txType,
      account_id: accountId,
      to_account_id: txType === "transfer" ? toAccountId : null,
      parent_id: initialValues?.parent_id ?? null,
      merchant_name: trimmedMerchant,
      transaction_date: transactionDate || getTodayISO(),
      total_amount: Number(parsedAmount.toFixed(2)),
      currency,
      category: txType === "income" ? "other" : category,
      category_id: txType === "income" ? selectedIncomeId : `cat-${category}`,
      subcategory_id: txType === "income" ? null : subcategoryId !== "none" ? subcategoryId : null,
      items: txType === "expense" || txType === "refund" ? cleanedItems : [],
      notes: notes.trim(),
      tags: Array.from(new Set(parsedTags)),
      is_warranty: txType === "expense" && isWarranty,
      warranty_months: txType === "expense" && isWarranty ? warrantyMonths : 0,
      is_recurring: isRecurring,
    });
  };

  const typeOptions: { id: TransactionType; label: string }[] = [
    { id: "expense", label: lang === "en" ? "Expense" : "支出" },
    { id: "income", label: lang === "en" ? "Income" : "收入" },
    { id: "transfer", label: lang === "en" ? "Transfer" : "转账" },
    { id: "refund", label: lang === "en" ? "Refund" : "退款" },
  ];

  return (
    <form onSubmit={handleFormSubmit} className="space-y-4">
      {uncertainFields.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-semibold">
              {t.scan.lowConfidenceTitle} ({uncertainFields.length})
            </p>
            <p className="opacity-80 mt-0.5">{t.scan.lowConfidenceDesc}</p>
          </div>
        </div>
      )}

      {learnRulePrompt && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-900">
          <span className="inline-flex items-center gap-1.5">
            <Wand2 className="h-3.5 w-3.5 text-indigo-600" />
            {lang === "en"
              ? `Always categorize "${merchantName}" as ${t.categories[category]}?`
              : `以后「${merchantName}」都自动归类为「${t.categories[category]}」？`}
          </span>
          <Button
            type="button"
            size="sm"
            onClick={() => void handleCreateLearnedRule()}
            className="h-7 px-2.5 text-xs"
          >
            {lang === "en" ? "Save Rule" : "好，记住"}
          </Button>
        </div>
      )}

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

          {/* Transaction Type Switcher */}
          <div className="grid grid-cols-4 gap-1 rounded-lg border border-border bg-secondary/40 p-1">
            {typeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => { setTxType(opt.id); if (opt.id !== "expense") setShowAdvanced(true); if(opt.id==="transfer" && txType!=="transfer") {setAccountId("");setToAccountId("");} }}
                className={cn(
                  "rounded-md py-1.5 text-xs font-medium transition-colors",
                  txType === opt.id
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

      {/* Core 3 fields: Merchant, Amount (+Currency), Category */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="merchant_name">{txType === "income" ? (lang === "en" ? "Income source" : "收入来源") : t.form.merchant}</Label>
          {isUncertain("merchant_name") && (
            <Badge variant="warning">{t.form.uncertainBadge}</Badge>
          )}
        </div>
        <Input
          id="merchant_name"
          value={merchantName}
          onChange={(e) => setMerchantName(e.target.value)}
          placeholder={txType === "income" ? (lang === "en" ? "e.g. Employer" : "例如：兼职工资") : t.form.merchantPlaceholder}
          className={cn(highlightClass("merchant_name"))}
          disabled={isSubmitting}
        />
      </div>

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

      {txType === "income" ? (
        <div key="income-category" className="space-y-1.5">
          <Label>{lang === "en" ? "Income category" : "收入分类"}</Label>
          <Select key="income-category-select" value={selectedIncomeId} onValueChange={v=>{if(isIncomeCategoryId(v))setIncomeId(v);}} disabled={isSubmitting}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {!incomeCategories.some(c=>c.id===selectedIncomeId) && <SelectItem value={selectedIncomeId}>{incomeCategoryLabel(selectedIncomeId,categories,lang)}</SelectItem>}
              {incomeCategories.map(c=><SelectItem key={c.id} value={c.id}>{lang==="en"?c.name_en:c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      ) : txType !== "transfer" && (
      <div key="expense-category" className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label>{t.form.category}</Label>
          {isUncertain("category") && (
            <Badge variant="warning">{t.form.uncertainBadge}</Badge>
          )}
        </div>
        <Select
          value={category}
          key="expense-category-select"
          onValueChange={(v) => {if(EXPENSE_CATEGORIES.includes(v as ExpenseCategory))handleCategoryChange(v as ExpenseCategory);}}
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

      )}

      {/* Collapsible More Options for beginners */}
      {compactDefault && (
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between rounded-xl border border-border bg-secondary/40 px-3.5 py-2 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          <span>
            {lang === "en"
              ? "More options (Account, Date, Items, Tags, Warranty)"
              : "更多选项（账户 / 日期 / 明细 / 标签 / 保修）"}
          </span>
          {showAdvanced ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
      )}

      {showAdvanced && (
        <div className="space-y-4 pt-1">
          {/* Account(s) + Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>
                {txType === "transfer"
                  ? lang === "en"
                    ? "From Account"
                    : "转出账户"
                  : txType === "income" || txType === "refund"
                  ? (lang === "en" ? "Receiving account" : "到账账户")
                  : lang === "en"
                    ? "Account / Payment"
                    : "支付账户"}
              </Label>
              <Select value={accountId} onValueChange={setAccountId} disabled={isSubmitting}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={lang==="en"?"Choose account":"选择账户"} />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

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
          </div>

          {txType === "transfer" && (
            <div className="space-y-1.5">
              <Label>{lang === "en" ? "To Account" : "转入账户"}</Label>
              <Select value={toAccountId} onValueChange={setToAccountId} disabled={isSubmitting}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={lang==="en"?"Choose account":"选择账户"} />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {txType !== "income" && txType !== "transfer" && subCategories.length > 0 && (
            <div className="space-y-1.5">
              <Label>{lang === "en" ? "Subcategory (Optional)" : "二级分类（可选）"}</Label>
              <Select
                value={subcategoryId}
                onValueChange={setSubcategoryId}
                disabled={isSubmitting}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">
                    {lang === "en" ? "— None —" : "— 不选二级分类 —"}
                  </SelectItem>
                  {subCategories.map((sub) => (
                    <SelectItem key={sub.id} value={sub.id}>
                      {lang === "en" ? sub.name_en : sub.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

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
              <p className="rounded-md border border-dashed border-border py-2.5 text-center text-xs text-muted-foreground">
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
                      onChange={(e) => handleUpdateItem(idx, { name: e.target.value })}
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
                        handleUpdateItem(idx, { quantity: Number(e.target.value) || 1 })
                      }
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

          {/* Smart Flags */}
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
                  min={0}
                  max={120}
                  value={warrantyMonths}
                  onChange={(e) => setWarrantyMonths(Math.min(120, Math.max(0, Math.trunc(Number(e.target.value) || 0))))}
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

          {/* Tags + Notes */}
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
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-2 pt-1">
        <Button type="submit" disabled={isSubmitting} className="flex-1 h-10">
          {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitLabel}
        </Button>
        {extraActions}
      </div>
    </form>
  );
}
