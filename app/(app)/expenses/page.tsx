"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { LocalReceiptImage } from "@/components/expenses/LocalReceiptImage";
import {
  Search,
  X,
  Trash2,
  ScanLine,
  Loader2,
  ReceiptText,
  Download,
  Archive,
  ShieldCheck,
  RotateCcw,
  FileSpreadsheet,
  CheckCircle2,
  Inbox,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ExpenseForm,
  type ExpenseFormValues,
} from "@/components/expenses/ExpenseForm";
import { ReceiptAttachment } from "@/components/expenses/ReceiptAttachment";
import { canAttachReceipt } from "@/lib/receipt-evidence";
import { incomeCategoryLabel } from "@/lib/income";
import { SplitTools } from "@/components/expenses/SplitTools";
import {
  db,
  getLocalImageBlob,
  localCreateExpense,
  localDeleteExpense,
  localUpdateExpense,
} from "@/lib/db/dexie";
import { getReceiptSignedUrl } from "@/lib/supabase/expenses";
import {
  exportExpensesCsv,
  exportReimbursementZip,
} from "@/lib/export-utils";
import {
  CATEGORY_BADGE_STYLES,
  EXPENSE_CATEGORIES,
  formatMoney,
  getTodayISO,
  type Expense,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";
import { cn } from "@/lib/utils";

const EMPTY_QUERY_ROWS: never[] = [];

export default function ExpensesPage() {
  const { t, lang } = useI18n();
  const { cloudSyncEnabled, isOnline, userId, triggerSync, activeLedgerId } =
    useLocalApp();

  const [txFilter, setTxFilter] = useState("all");
  const incomeCategories = useLiveQuery(()=>db.categories.filter(c=>c.kind==="income").toArray(),[]) ?? EMPTY_QUERY_ROWS;
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [accountFilter, setAccountFilter] = useState("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [onlyReimburse, setOnlyReimburse] = useState(false);
  const [onlyMissingReceipt, setOnlyMissingReceipt] = useState(false);
  const detailRequest = useRef(0);
  const activeDetailId = useRef<string | null>(null);
  const previewRef = useRef<string | null>(null);

  useEffect(() => () => {
    ++detailRequest.current;
    activeDetailId.current = null;
    if (previewRef.current?.startsWith("blob:")) URL.revokeObjectURL(previewRef.current);
  }, []);

  const [selected, setSelected] = useState<Expense | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [showRefundInput, setShowRefundInput] = useState(false);
  const [refundAmountInput, setRefundAmountInput] = useState("");
  const [exportingZip, setExportingZip] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const allExpenses =
    useLiveQuery(
      () =>
        db.expenses
          .orderBy("transaction_date")
          .reverse()
          .filter(
            (e) =>
              !e.is_deleted &&
              (e.user_id === "local" || e.user_id === userId) && (e.ledger_id || "local-default") === activeLedgerId
          )
          .toArray(),
      [activeLedgerId, userId]
    ) ?? EMPTY_QUERY_ROWS;
  const accounts = useLiveQuery(() => db.accounts.toArray(), []) ?? EMPTY_QUERY_ROWS;
  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.name])),
    [accounts]
  );

  const draftExpenses = useMemo(
    () => allExpenses.filter((e) => e.status === "draft"),
    [allExpenses]
  );

  const expenses = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return allExpenses.filter((e) => {
      if (txFilter !== "all" && (e.type ?? "expense") !== txFilter) return false;
      if (onlyMissingReceipt && !canAttachReceipt(e)) return false;
      if (category !== "all" && (txFilter==="income" ? (e.category_id?.startsWith("income-") ? e.category_id : "income-other")!==category : e.category !== category)) return false;
      if (accountFilter !== "all" && e.account_id !== accountFilter) return false;
      if (startDate && e.transaction_date < startDate) return false;
      if (endDate && e.transaction_date > endDate) return false;
      if (
        onlyReimburse &&
        !e.tags.some(
          (tag) => tag.toLowerCase() === "reimburse" || tag.includes("报销")
        )
      ) {
        return false;
      }
      if (kw) {
        const hit =
          e.merchant_name.toLowerCase().includes(kw) ||
          e.notes.toLowerCase().includes(kw) ||
          e.tags.some((tg) => tg.toLowerCase().includes(kw)) ||
          e.items.some((it) => it.name.toLowerCase().includes(kw));
        if (!hit) return false;
      }
      return true;
    });
  }, [allExpenses, search, category, accountFilter, startDate, endDate, onlyReimburse, onlyMissingReceipt, txFilter]);

  const releasePreview = () => {
    if (previewRef.current?.startsWith("blob:")) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
    setImagePreviewUrl(null);
  };
  const openDetail = async (expense: Expense) => {
    const request = ++detailRequest.current;
    activeDetailId.current = expense.id;
    releasePreview();
    setSelected(expense);
    setDrawerError(null);
    setLoadingImage(Boolean(expense.local_image_id || expense.receipt_image_path));
    try {
      const blob = expense.local_image_id ? await getLocalImageBlob(expense.local_image_id, true) : null;
      if (request !== detailRequest.current) return;
      const url = blob ? URL.createObjectURL(blob) : expense.receipt_image_path && isOnline
        ? await getReceiptSignedUrl(expense.receipt_image_path) : null;
      if (request !== detailRequest.current) return;
      previewRef.current = url;
      setImagePreviewUrl(url);
    } catch {
      // Leave the preview unavailable; the expense itself is still editable.
    } finally {
      if (request === detailRequest.current) setLoadingImage(false);
    }
  };

  const closeDetail = () => {
    ++detailRequest.current;
    activeDetailId.current = null;
    releasePreview();
    setLoadingImage(false);
    setSelected(null);
    setImagePreviewUrl(null);
    setDrawerError(null);
    setConfirmingDelete(false);
    setShowRefundInput(false);
    setRefundAmountInput("");
  };

  const handleUpdate = async (values: ExpenseFormValues) => {
    if (!selected) return;
    setSaving(true);
    setDrawerError(null);
    try {
      await localUpdateExpense(
        selected.id,
        { ...values, status: "confirmed" },
        cloudSyncEnabled
      );
      if (cloudSyncEnabled && isOnline) void triggerSync();
      closeDetail();
    } catch (err) {
      setDrawerError(
        err instanceof Error ? err.message : "Failed to update expense."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleOpenRefund = () => {
    if (!selected) return;
    setRefundAmountInput(String(selected.total_amount));
    setShowRefundInput(true);
  };

  const handleConfirmRefund = async () => {
    if (!selected) return;
    const amt = Number(refundAmountInput);
    if (!Number.isFinite(amt) || amt <= 0) {
      setDrawerError(
        lang === "en" ? "Enter a valid refund amount." : "请输入有效的退款金额。"
      );
      return;
    }

    try {
    await localCreateExpense(
      {
        ledger_id: activeLedgerId,
        type: "refund",
        account_id: selected.account_id || "acc-octopus",
        parent_id: selected.id,
        merchant_name: `${selected.merchant_name} (${lang === "en" ? "Refund" : "退款"})`,
        transaction_date: getTodayISO(),
        total_amount: Number(amt.toFixed(2)),
        currency: selected.currency,
        category: selected.category,
        subcategory_id: selected.subcategory_id,
        items: [],
        notes: `Refund for ${selected.merchant_name} (${selected.transaction_date})`,
        tags: ["refund"],
        status: "confirmed",
      },
      { userId, cloudSyncEnabled }
    );
    } catch {
      setDrawerError(lang === "en" ? "Refund exceeds the remaining amount or the original expense is invalid." : "退款超过原支出剩余额度，或原记录无效。");
      return;
    }
    closeDetail();
  };

  const handleDelete = async () => {
    if (!selected) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }

    setDeleting(true);
    try {
      await localDeleteExpense(selected.id, cloudSyncEnabled);
      if (cloudSyncEnabled && isOnline) void triggerSync();
      closeDetail();
    } finally {
      setDeleting(false);
    }
  };

  const handleExportReimburseZip = async () => {
    if (expenses.length === 0) return;
    setExportingZip(true);
    try {
      await exportReimbursementZip(
        expenses,
        onlyReimburse ? "reimburse" : "export"
      );
    } finally {
      setExportingZip(false);
    }
  };

  const resetFilters = () => {
    setTxFilter("all");
    setSearch("");
    setCategory("all");
    setAccountFilter("all");
    setStartDate("");
    setEndDate("");
    setOnlyReimburse(false);
    setOnlyMissingReceipt(false);
  };

  const hasFilters = Boolean(
    search ||
      category !== "all" ||
      accountFilter !== "all" ||
      startDate ||
      endDate ||
      onlyReimburse || onlyMissingReceipt || txFilter !== "all"
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t.expenses.title}
        </h1>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button asChild size="sm" variant="outline"><Link href="/scan?type=income">{lang==="en"?"Record income":"记收入"}</Link></Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => exportExpensesCsv(expenses)}
            disabled={expenses.length === 0}
            className="h-8 gap-1 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleExportReimburseZip()}
            disabled={expenses.length === 0 || exportingZip}
            className="h-8 gap-1 text-xs"
          >
            {exportingZip ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Archive className="h-3.5 w-3.5" />
            )}
            {lang === "en" ? "Reimburse ZIP" : "报销打包 ZIP"}
          </Button>
          <Button variant="outline" size="sm" asChild className="h-8 gap-1 text-xs">
            <Link href="/reconcile">
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {lang === "en" ? "Import / Match" : "导入对账"}
            </Link>
          </Button>
          <Button asChild size="sm" className="h-8 gap-1.5 text-xs">
            <Link href="/scan">
              <ScanLine className="h-3.5 w-3.5" />
              {t.nav.scan}
            </Link>
          </Button>
        </div>
      </div>

      {/* Review Queue (Draft / Offline-Scanned Inbox) */}
      {draftExpenses.length > 0 && (
        <Card className="border-amber-300 bg-amber-50/40 py-4 gap-2">
          <CardContent className="space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
              <Inbox className="h-4 w-4 text-amber-600" />
              <span>
                {lang === "en"
                  ? `Review Queue (${draftExpenses.length} waiting for confirmation)`
                  : `待确认收件箱（${draftExpenses.length} 笔待核对）`}
              </span>
            </div>
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              {draftExpenses.map((d) => (
                <div
                  key={d.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => void openDetail(d)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="font-medium truncate">{d.merchant_name}</p>
                    <p className="font-mono text-muted-foreground">
                      {d.transaction_date} · {formatMoney(d.total_amount, d.currency)}
                    </p>
                  </button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void localUpdateExpense(
                        d.id,
                        { status: "confirmed" },
                        cloudSyncEnabled
                      )
                    }
                    className="h-7 gap-1 text-xs shrink-0"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    {lang === "en" ? "Confirm" : "确认入账"}
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card className="border-border shadow-none">
        <CardContent className="pt-4 space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.expenses.searchPlaceholder}
              className="pl-9"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t.expenses.allCategories}</SelectItem>
                {txFilter==="income" ? incomeCategories.map(c=><SelectItem key={c.id} value={c.id}>{lang==="en"?c.name_en:c.name}</SelectItem>) : EXPENSE_CATEGORIES.map((cat) => (
                  <SelectItem key={cat} value={cat}>
                    {t.categories[cat]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={accountFilter} onValueChange={setAccountFilter}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {lang === "en" ? "All Accounts" : "全部账户"}
                </SelectItem>
                {accounts.map((acc) => (
                  <SelectItem key={acc.id} value={acc.id}>
                    {acc.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />

            <Input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setOnlyReimburse((v) => !v)}
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
                onlyReimburse
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-muted-foreground hover:text-foreground"
              )}
            >
              #reimburse / 报销
            </button>

            <button type="button" aria-pressed={onlyMissingReceipt}
              onClick={() => setOnlyMissingReceipt(v => !v)}
              className={cn("rounded-full border px-2.5 py-0.5 text-xs font-medium",
                onlyMissingReceipt ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground")}>
              {lang === "en" ? "Missing receipt" : "缺少凭证"}
            </button>
            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={resetFilters}
                className="h-7 text-xs text-muted-foreground"
              >
                {t.expenses.reset}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-1 rounded-lg bg-secondary/50 p-1">
        {[["all","全部","All"],["expense","支出","Expense"],["income","收入","Income"],["refund","退款","Refund"],["transfer","转账","Transfer"]].map(([id,zh,en])=>
          <button key={id} type="button" aria-pressed={txFilter===id} onClick={()=>{setTxFilter(id);setCategory("all");}}
            className={cn("flex-1 rounded-md px-2 py-2 text-xs font-medium",txFilter===id?"bg-background shadow-sm":"text-muted-foreground")}>{lang==="en"?en:zh}</button>)}
      </div>
      {expenses.length === 0 ? (
        <Card className="border-border shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <ReceiptText className="h-8 w-8 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{t.expenses.empty}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="divide-y divide-border rounded-xl border border-border bg-card overflow-hidden">
          {expenses.map((expense) => {
            const txType = expense.type ?? "expense";
            const accName = expense.account_id
              ? accountMap.get(expense.account_id)
              : undefined;
            return (
              <button
                key={expense.id}
                type="button"
                onClick={() => void openDetail(expense)}
                className="flex w-full items-center justify-between gap-4 px-4 py-3.5 text-left transition-colors hover:bg-secondary/60"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="truncate font-medium text-sm">
                      {expense.merchant_name}
                    </span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "shrink-0 text-[11px]",
                        CATEGORY_BADGE_STYLES[expense.category]
                      )}
                    >
                      {txType==="income" ? incomeCategoryLabel(expense.category_id,incomeCategories,lang) : t.categories[expense.category]}
                    </Badge>
                    {txType !== "expense" && (
                      <Badge variant="secondary" className="text-[10px]">
                        {txType === "income"
                          ? lang === "en"
                            ? "Income"
                            : "收入"
                          : txType === "refund"
                            ? lang === "en"
                              ? "Refund"
                              : "退款"
                            : lang === "en"
                              ? "Transfer"
                              : "转账"}
                      </Badge>
                    )}
                    {expense.is_warranty && (
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className="font-mono">{expense.transaction_date}</span>
                    {accName && <span>· {accName}</span>}
                    {expense.items.length > 0 && (
                      <span>
                        ·{" "}
                        {t.expenses.itemsCount.replace(
                          "{count}",
                          String(expense.items.length)
                        )}
                      </span>
                    )}
                    {expense.tags.slice(0, 3).map((tag) => (
                      <span key={tag} className="text-foreground/70">
                        #{tag}
                      </span>
                    ))}
                  </div>
                </div>

                <div
                  className={cn(
                    "shrink-0 text-right font-mono text-sm font-semibold",
                    txType === "income" || txType === "refund"
                      ? "text-emerald-600"
                      : txType === "transfer"
                        ? "text-muted-foreground"
                        : ""
                  )}
                >
                  {txType === "income" || txType === "refund" ? "+" : ""}
                  {formatMoney(expense.total_amount, expense.currency)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selected && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
          onClick={closeDetail}
        >
          <div
            className="h-full w-full max-w-lg overflow-y-auto border-l border-border bg-background p-5 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 className="text-base font-semibold">
                {t.expenses.detailTitle}
              </h2>
              <div className="flex items-center gap-1">
                {(selected.type ?? "expense") === "expense" && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleOpenRefund}
                    className="h-7 gap-1 text-xs"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {lang === "en" ? "Refund" : "关联退款"}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={closeDetail}
                  aria-label={t.expenses.close}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {canAttachReceipt(selected) && (
              <div className="rounded-lg border border-border p-3 space-y-2">
                <p className="text-xs text-muted-foreground">{lang === "en" ? "No receipt attached" : "此笔账目尚无小票凭证"}</p>
                <ReceiptAttachment key={selected.id} expense={selected} onAttached={updated => {
                  if (activeDetailId.current === updated.id) void openDetail(updated);
                }} />
              </div>
            )}

            {(selected.local_image_id || selected.receipt_image_path) && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">
                  {t.expenses.receiptImage}
                </p>
                {loadingImage ? (
                  <div className="flex h-36 items-center justify-center rounded-lg border border-border bg-secondary text-xs text-muted-foreground gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t.expenses.loadingImage}
                  </div>
                ) : imagePreviewUrl ? (
                  <a
                    href={imagePreviewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="block overflow-hidden rounded-lg border border-border bg-secondary"
                  >
                    <LocalReceiptImage
                      src={imagePreviewUrl}
                      alt={selected.merchant_name}
                      className="max-h-60 w-full object-contain"
                    />
                  </a>
                ) : null}
              </div>
            )}

            {showRefundInput && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50/50 p-3 space-y-2 text-xs">
                <p className="font-semibold text-emerald-900">
                  {lang === "en"
                    ? `Record Refund (${selected.currency})`
                    : `录入关联退款金额（${selected.currency}）`}
                </p>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    step="0.01"
                    value={refundAmountInput}
                    onChange={(e) => setRefundAmountInput(e.target.value)}
                    className="h-8 font-mono text-xs bg-card"
                  />
                  <Button
                    size="sm"
                    onClick={() => void handleConfirmRefund()}
                    className="h-8 text-xs shrink-0"
                  >
                    {lang === "en" ? "Save Refund" : "确认退款"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowRefundInput(false)}
                    className="h-8 text-xs shrink-0"
                  >
                    {lang === "en" ? "Cancel" : "取消"}
                  </Button>
                </div>
              </div>
            )}

            {(selected.type??"expense")==="expense" && <SplitTools expense={selected} onSplitComplete={closeDetail} />}

            {drawerError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {drawerError}
              </div>
            )}

            <ExpenseForm
              key={selected.id}
              initialValues={{
                type: selected.type ?? "expense",
                account_id: selected.account_id ?? "acc-octopus",
                to_account_id: selected.to_account_id,
                parent_id: selected.parent_id,
                merchant_name: selected.merchant_name,
                transaction_date: selected.transaction_date,
                total_amount: selected.total_amount,
                currency: selected.currency,
                category: selected.category,
                category_id: selected.category_id,
                subcategory_id: selected.subcategory_id,
                items: selected.items,
                notes: selected.notes,
                tags: selected.tags,
                is_warranty: selected.is_warranty,
                warranty_months: selected.warranty_months,
                is_recurring: selected.is_recurring,
              }}
              submitLabel={t.expenses.saveChanges}
              isSubmitting={saving || deleting}
              onSubmit={handleUpdate}
              extraActions={
                <Button
                  type="button"
                  variant={confirmingDelete ? "destructive" : "outline"}
                  onClick={handleDelete}
                  disabled={saving || deleting}
                  className={
                    confirmingDelete
                      ? "h-10 gap-1.5"
                      : "h-10 gap-1.5 text-destructive hover:text-destructive border-destructive/30"
                  }
                >
                  {deleting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="h-4 w-4" />
                  )}
                  {confirmingDelete
                    ? lang === "en"
                      ? "Confirm Delete?"
                      : "再点一次确认删除"
                    : t.expenses.deleteBtn}
                </Button>
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}
