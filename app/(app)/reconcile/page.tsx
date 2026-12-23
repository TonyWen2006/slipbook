"use client";

import React, { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Upload,
  CheckCircle2,
  AlertCircle,
  Undo2,
  PlusCircle,
  Link2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  decodeBillBuffer,
  parseBillCsv,
  type ParsedBillResult,
} from "@/lib/bill-importer";
import { computeTwoWayReconciliation } from "@/lib/reconciliation";
import { applyRules } from "@/lib/rules-engine";
import { db, localCreateExpense } from "@/lib/db/dexie";
import { convertAmount } from "@/lib/exchange-rates";
import { formatMoney, type StatementTxn } from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

export default function ReconcilePage() {
  const { lang } = useI18n();
  const { primaryCurrency, rates, userId, cloudSyncEnabled } = useLocalApp();

  const accounts =
    useLiveQuery(() => db.accounts.filter((a) => !a.archived).toArray(), []) ??
    [];
  const expenses =
    useLiveQuery(
      () => db.expenses.filter((e) => !e.is_deleted).toArray(),
      []
    ) ?? [];
  const statementTxns =
    useLiveQuery(
      () => db.statement_txns.orderBy("txn_time").reverse().toArray(),
      []
    ) ?? [];
  const rules = useLiveQuery(() => db.rules.toArray(), []) ?? [];

  const [targetAccountId, setTargetAccountId] = useState("acc-alipay");
  const [parsedPreview, setParsedPreview] = useState<ParsedBillResult | null>(
    null
  );
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [lastBatchId, setLastBatchId] = useState<string | null>(null);

  const twoWay = useMemo(
    () => computeTwoWayReconciliation(statementTxns, expenses),
    [statementTxns, expenses]
  );
  const reconciliation = twoWay.statementResults;
  const ledgerOnlyExpenses = twoWay.ledgerOnlyExpenses;

  const autoMatched = reconciliation.filter((r) => r.bucket === "auto_matched");
  const amountMismatches = reconciliation.filter(
    (r) => r.bucket === "amount_mismatch"
  );
  const pendingReview = reconciliation.filter(
    (r) => r.bucket === "pending_review"
  );
  const missingReceipts = reconciliation.filter(
    (r) => r.bucket === "unmatched" && r.txn.direction === "out"
  );

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const buffer = await file.arrayBuffer();
    const text = decodeBillBuffer(buffer);
    const parsed = parseBillCsv(text, primaryCurrency);
    setParsedPreview(parsed);
    setImportNotice(null);

    if (parsed.source === "alipay") setTargetAccountId("acc-alipay");
    if (parsed.source === "wechat") setTargetAccountId("acc-wechat");
  };

  const handleConfirmImport = async (mode: "reconcile_pool" | "direct_expenses") => {
    if (!parsedPreview || parsedPreview.rows.length === 0) return;

    const batchId = crypto.randomUUID();
    const now = new Date().toISOString();

    // Deduplicate against existing external_id
    const existingIds = new Set(statementTxns.map((t) => t.external_id));
    const freshRows = parsedPreview.rows.filter(
      (r) => !existingIds.has(r.external_id)
    );

    if (freshRows.length === 0) {
      setImportNotice(
        lang === "en"
          ? "All rows in this file were already imported (0 duplicates added)."
          : "该文件中的所有流水均已导入过，已自动去重跳过。"
      );
      setParsedPreview(null);
      return;
    }

    const txnsToInsert: StatementTxn[] = freshRows.map((r) => ({
      ...r,
      id: crypto.randomUUID(),
      ledger_id: "local-default",
      account_id: targetAccountId,
      import_batch_id: batchId,
      created_at: now,
    }));

    await db.statement_txns.bulkPut(txnsToInsert);

    if (mode === "direct_expenses") {
      for (const txn of txnsToInsert) {
        const applied = applyRules(
          {
            merchant_name: txn.merchant,
            total_amount: txn.amount,
            account_id: txn.account_id,
            category: "other",
            tags: [txn.source],
          },
          rules
        );

        const baseAmt = convertAmount(
          txn.amount,
          txn.currency,
          primaryCurrency,
          rates
        );

        const exp = await localCreateExpense(
          {
            type: txn.direction === "in" ? "income" : "expense",
            account_id: applied.account_id || txn.account_id,
            merchant_name: txn.merchant,
            transaction_date: txn.txn_time,
            total_amount: txn.amount,
            currency: txn.currency,
            fx_rate: txn.amount > 0 ? Number((baseAmt / txn.amount).toFixed(6)) : 1,
            base_amount: baseAmt,
            category: applied.category,
            subcategory_id: applied.subcategory_id,
            items: [],
            notes: txn.raw_note || "",
            tags: applied.tags,
            match_status: "matched",
            import_batch_id: batchId,
            status: "confirmed",
          },
          { userId, cloudSyncEnabled }
        );

        await db.statement_txns.update(txn.id, {
          matched_expense_id: exp.id,
          match_score: 100,
          match_status: "matched",
        });
      }
    }

    setLastBatchId(batchId);
    setParsedPreview(null);
    setImportNotice(
      lang === "en"
        ? `Imported ${freshRows.length} rows (${parsedPreview.rows.length - freshRows.length} duplicates skipped).`
        : `成功导入 ${freshRows.length} 条流水（自动跳过 ${parsedPreview.rows.length - freshRows.length} 条重复记录）。`
    );
  };

  const handleUndoLastBatch = async () => {
    if (!lastBatchId) return;
    await db.statement_txns
      .where("import_batch_id")
      .equals(lastBatchId)
      .delete();
    await db.expenses
      .where("import_batch_id")
      .equals(lastBatchId)
      .delete();
    setLastBatchId(null);
    setImportNotice(
      lang === "en" ? "Last import batch undone." : "已整批撤销上次导入！"
    );
  };

  const handleConfirmMatch = async (txnId: string, expenseId: string, score: number) => {
    await db.statement_txns.update(txnId, {
      matched_expense_id: expenseId,
      match_score: score,
      match_status: "matched",
    });
    await db.expenses.update(expenseId, { match_status: "matched" });
  };

  const handleCreateFromMissing = async (txn: StatementTxn) => {
    const applied = applyRules(
      {
        merchant_name: txn.merchant,
        total_amount: txn.amount,
        account_id: txn.account_id,
        category: "other",
        tags: ["no-receipt", txn.source],
      },
      rules
    );
    const baseAmt = convertAmount(
      txn.amount,
      txn.currency,
      primaryCurrency,
      rates
    );
    const exp = await localCreateExpense(
      {
        type: "expense",
        account_id: applied.account_id || txn.account_id,
        merchant_name: txn.merchant,
        transaction_date: txn.txn_time,
        total_amount: txn.amount,
        currency: txn.currency,
        fx_rate: txn.amount > 0 ? Number((baseAmt / txn.amount).toFixed(6)) : 1,
        base_amount: baseAmt,
        category: applied.category,
        subcategory_id: applied.subcategory_id,
        items: [],
        notes: txn.raw_note || (lang === "en" ? "Backfilled from statement" : "由对账流水一键补录"),
        tags: applied.tags,
        match_status: "matched",
        status: "confirmed",
      },
      { userId, cloudSyncEnabled }
    );
    await handleConfirmMatch(txn.id, exp.id, 100);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {lang === "en" ? "Bill Import & Reconciliation" : "账单导入与流水对账"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {lang === "en"
            ? "Import Alipay (GBK CSV), WeChat Pay CSV, or Bank CSV — auto-match receipts and spot missing ones."
            : "支持支付宝（自动解 GBK）、微信支付与银行 CSV 流水导入，自动匹配小票并找出“花了钱但没留票”的缺口。"}
        </p>
      </div>

      {/* Importer Card */}
      <Card className="border-border shadow-none">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            {lang === "en" ? "1. Import Statement CSV" : "第一步：导入平台账单 CSV"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? "Auto-detects GBK/UTF-8, skips preamble notes, and deduplicates by transaction ID."
              : "自动识别编码、跳过前置说明行与“不计收支”行，按交易单号自动去重，支持整批撤销。"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Select value={targetAccountId} onValueChange={setTargetAccountId}>
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary/90">
              <Upload className="h-3.5 w-3.5" />
              {lang === "en" ? "Choose CSV File" : "选择账单 CSV 文件"}
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>

            {lastBatchId && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleUndoLastBatch()}
                className="h-9 gap-1.5 text-xs"
              >
                <Undo2 className="h-3.5 w-3.5" />
                {lang === "en" ? "Undo Last Import" : "整批撤销上次导入"}
              </Button>
            )}
          </div>

          {importNotice && (
            <p className="text-xs font-medium text-emerald-700">{importNotice}</p>
          )}

          {parsedPreview && (
            <div className="space-y-3 rounded-lg border border-border bg-secondary/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold">
                  {lang === "en"
                    ? `Detected: ${parsedPreview.source.toUpperCase()} · ${parsedPreview.rows.length} valid rows (${parsedPreview.skippedCount} skipped)`
                    : `已识别来源：${parsedPreview.source.toUpperCase()} · 共 ${parsedPreview.rows.length} 条有效流水（跳过 ${parsedPreview.skippedCount} 条说明/无效行）`}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => void handleConfirmImport("reconcile_pool")}
                    className="h-8 text-xs"
                  >
                    {lang === "en"
                      ? "Import to Reconcile Pool"
                      : "导入对账池（推荐）"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleConfirmImport("direct_expenses")}
                    className="h-8 text-xs"
                  >
                    {lang === "en" ? "Import as Expenses" : "直接入账"}
                  </Button>
                </div>
              </div>

              <div className="max-h-44 overflow-y-auto divide-y divide-border rounded border border-border bg-background text-xs">
                {parsedPreview.rows.slice(0, 15).map((r, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between px-3 py-1.5"
                  >
                    <span className="truncate">
                      <span className="font-mono text-muted-foreground mr-2">
                        {r.txn_time}
                      </span>
                      {r.merchant}
                    </span>
                    <span className="font-mono font-medium shrink-0">
                      {r.direction === "in" ? "+" : "-"}
                      {formatMoney(r.amount, r.currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Two-Way Reconciliation Summary KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card className="py-3 gap-0.5 border-t-2 border-t-emerald-500">
          <CardHeader className="pb-0">
            <CardTitle className="text-xs text-muted-foreground">
              {lang === "en" ? "Matched" : "已对齐"}
            </CardTitle>
          </CardHeader>
          <CardContent className="font-mono text-xl font-bold text-emerald-600">
            {autoMatched.length}
          </CardContent>
        </Card>
        <Card className="py-3 gap-0.5 border-t-2 border-t-amber-500">
          <CardHeader className="pb-0">
            <CardTitle className="text-xs text-muted-foreground">
              {lang === "en" ? "Amount Diff" : "金额有差异"}
            </CardTitle>
          </CardHeader>
          <CardContent className="font-mono text-xl font-bold text-amber-600">
            {amountMismatches.length + pendingReview.length}
          </CardContent>
        </Card>
        <Card className="py-3 gap-0.5 border-t-2 border-t-red-500">
          <CardHeader className="pb-0">
            <CardTitle className="text-xs text-muted-foreground">
              {lang === "en" ? "Statement Only" : "账单有、账本无"}
            </CardTitle>
          </CardHeader>
          <CardContent className="font-mono text-xl font-bold text-red-600">
            {missingReceipts.length}
          </CardContent>
        </Card>
        <Card className="py-3 gap-0.5 border-t-2 border-t-indigo-500">
          <CardHeader className="pb-0">
            <CardTitle className="text-xs text-muted-foreground">
              {lang === "en" ? "Ledger Only" : "账本有、账单无"}
            </CardTitle>
          </CardHeader>
          <CardContent className="font-mono text-xl font-bold text-indigo-600">
            {ledgerOnlyExpenses.length}
          </CardContent>
        </Card>
      </div>

      {/* Amount Mismatches */}
      {amountMismatches.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5">
              <AlertCircle className="h-4 w-4 text-amber-500" />
              {lang === "en"
                ? "Amount Mismatch (Tip / FX / Discount)"
                : "两边都有但金额有差异（小费 / 汇率 / 折扣）"}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border p-0">
            {amountMismatches.map((item) => (
              <div
                key={item.txn.id}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {item.txn.merchant} ·{" "}
                    <span className="font-mono">
                      {lang === "en" ? "Statement" : "账单"} {formatMoney(item.txn.amount, item.txn.currency)}
                    </span>{" "}
                    vs{" "}
                    <span className="font-mono">
                      {lang === "en" ? "Receipt" : "小票"}{" "}
                      {item.bestExpense
                        ? formatMoney(item.bestExpense.total_amount, item.bestExpense.currency)
                        : "-"}
                    </span>
                  </p>
                </div>
                {item.bestExpense && (
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        await db.expenses.update(item.bestExpense!.id, {
                          total_amount: item.txn.amount,
                          match_status: "matched",
                        });
                        await handleConfirmMatch(item.txn.id, item.bestExpense!.id, item.score);
                      }}
                      className="h-7 text-xs"
                    >
                      {lang === "en" ? "Use Statement" : "以账单为准"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void handleConfirmMatch(item.txn.id, item.bestExpense!.id, item.score)
                      }
                      className="h-7 text-xs"
                    >
                      {lang === "en" ? "Keep Receipt" : "保留小票"}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Reverse Gap: Ledger Only */}
      {ledgerOnlyExpenses.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5">
              <AlertCircle className="h-4 w-4 text-indigo-500" />
              {lang === "en"
                ? "In Ledger Only (Cash / Other Card / Duplicate?)"
                : "账本有、账单无（可能是现金 / 另一张卡 / 重复记账）"}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border p-0">
            {ledgerOnlyExpenses.map((e) => (
              <div
                key={e.id}
                className="flex items-center justify-between gap-3 px-5 py-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-medium truncate">{e.merchant_name}</p>
                  <p className="font-mono text-muted-foreground">
                    {e.transaction_date}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono font-semibold">
                    {formatMoney(e.total_amount, e.currency)}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void db.expenses.update(e.id, { match_status: "ignored" })
                    }
                    className="h-7 text-xs"
                  >
                    {lang === "en" ? "Mark Checked" : "已核对"}
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Pending Confirmations */}
      {pendingReview.length > 0 && (
        <Card className="border-border shadow-none">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5">
              <Link2 className="h-4 w-4 text-amber-500" />
              {lang === "en" ? "Suggested Matches (55–79 pts)" : "疑似匹配（一键确认）"}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border p-0">
            {pendingReview.map((item) => (
              <div
                key={item.txn.id}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {item.txn.merchant} ·{" "}
                    <span className="font-mono">
                      {formatMoney(item.txn.amount, item.txn.currency)}
                    </span>{" "}
                    <Badge variant="outline" className="ml-1 text-[10px]">
                      {item.score} pts
                    </Badge>
                  </p>
                  {item.bestExpense && (
                    <p className="text-muted-foreground">
                      ↔ {item.bestExpense.merchant_name} ({item.bestExpense.transaction_date},{" "}
                      {formatMoney(item.bestExpense.total_amount, item.bestExpense.currency)})
                    </p>
                  )}
                </div>
                {item.bestExpense && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void handleConfirmMatch(
                        item.txn.id,
                        item.bestExpense!.id,
                        item.score
                      )
                    }
                    className="h-7 gap-1 text-xs"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    {lang === "en" ? "Confirm" : "确认关联"}
                  </Button>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Missing Receipt Gap List */}
      <Card className="border-border shadow-none">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-1.5">
            <AlertCircle className="h-4 w-4 text-red-500" />
            {lang === "en"
              ? "Missing-Receipt Gap Report"
              : "缺票报告（有流水但账本未记录/未留票）"}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {missingReceipts.length === 0 ? (
            <p className="py-10 text-center text-xs text-muted-foreground">
              {lang === "en"
                ? "All imported expenses are reconciled — zero missing receipts!"
                : "暂无缺票缺口！导入支付宝/微信 CSV 流水后即可自动比对。"}
            </p>
          ) : (
            <div className="divide-y divide-border">
              {missingReceipts.map(({ txn }) => (
                <div
                  key={txn.id}
                  className="flex items-center justify-between gap-3 px-5 py-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium truncate">{txn.merchant}</p>
                    <p className="font-mono text-muted-foreground">
                      {txn.txn_time} · {txn.source}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono font-semibold">
                      {formatMoney(txn.amount, txn.currency)}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCreateFromMissing(txn)}
                      className="h-7 gap-1 text-xs"
                    >
                      <PlusCircle className="h-3.5 w-3.5" />
                      {lang === "en" ? "Backfill" : "一键补录"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
