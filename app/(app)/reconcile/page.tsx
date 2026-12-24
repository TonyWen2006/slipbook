"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { incomeCategoryId, suggestIncomeKey, suggestStatementType } from "@/lib/income";
import { ExpenseForm, type ExpenseFormValues } from "@/components/expenses/ExpenseForm";
import { ReceiptAttachment } from "@/components/expenses/ReceiptAttachment";
import { receiptAttachmentTargets } from "@/lib/receipt-evidence";
import { CoachCard, TaskChecklist } from "@/components/onboarding/CoachCard";
import { TermTip } from "@/components/onboarding/TermTip";
import {
  markTaskDone,
  shouldShowCloseCoach,
  shouldShowImportChecklist,
} from "@/lib/onboarding";
import {
  Upload,
  CheckCircle2,
  AlertCircle,
  Undo2,
  PlusCircle,
  Link2,
  FileText,
  Archive,
  Lock,
  Loader2,
  Layers,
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
  filterFreshStatementRows,
  type DateOrder,
  type ParsedBillResult,
} from "@/lib/bill-importer";
import { parseStatementFile } from "@/lib/statement-formats";
import { importPdfStatement } from "@/lib/pdf-statement";
import { isPdfFile } from "@/lib/pdf-to-image";
import {
  buildMonthlyClosureRecord,
  computeMonthlyCloseSummary,
} from "@/lib/monthly-close";
import { exportReimbursementZip } from "@/lib/export-utils";
import { applyRules } from "@/lib/rules-engine";
import { db, localCreateExpense, localDeleteExpense, localUpdateExpense } from "@/lib/db/dexie";
import { convertAmount } from "@/lib/exchange-rates";
import {
  formatMoney,
  type StatementTxn,
  type TransactionType,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

const EMPTY_QUERY_ROWS: never[] = [];

export default function ReconcilePage() {
  const { lang } = useI18n();
  const {
    primaryCurrency,
    rates,
    userId,
    cloudSyncEnabled,
    activeLedgerId,
    isOnline,
    triggerSync,
    onboarding,
  } = useLocalApp();

  const defaultMonth = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }, []);

  const [selectedMonth, setSelectedMonth] = useState(defaultMonth);

  const accounts =
    useLiveQuery(() => db.accounts.filter((a) => !a.archived && a.ledger_id===activeLedgerId).toArray(), [activeLedgerId]) ?? EMPTY_QUERY_ROWS;
  const expenses =
    useLiveQuery(
      () =>
        db.expenses
          .filter(
            (e) =>
              !e.is_deleted &&
              (e.user_id === "local" || e.user_id === userId) && (e.ledger_id || "local-default") === activeLedgerId
          )
          .toArray(),
      [activeLedgerId, userId]
    ) ?? EMPTY_QUERY_ROWS;
  const statementTxns =
    useLiveQuery(
      () => db.statement_txns.orderBy("txn_time").reverse().filter((t) => t.ledger_id === activeLedgerId).toArray(),
      [activeLedgerId]
    ) ?? EMPTY_QUERY_ROWS;
  const rules = useLiveQuery(() => db.rules.toArray(), []) ?? EMPTY_QUERY_ROWS;
  const monthlyClosures =
    useLiveQuery(
      () => db.monthly_closures.orderBy("month").reverse().toArray(),
      []
    ) ?? EMPTY_QUERY_ROWS;

  const [editingStatement, setEditingStatement] = useState<StatementTxn|null>(null);
  const [statementError,setStatementError]=useState("");
  const [statementSaving,setStatementSaving]=useState(false);
  const [targetAccountId, setTargetAccountId] = useState("acc-bank");
  const [parsedPreview, setParsedPreview] = useState<ParsedBillResult | null>(
    null
  );
  const [parsingPdf, setParsingPdf] = useState(false);
  const [importing, setImporting] = useState(false);
  const [coverageReviewed,setCoverageReviewed]=useState(false);
  const [previewLedger, setPreviewLedger] = useState<string|null>(null);
  const [dateOrder,setDateOrder]=useState<DateOrder>("dmy");
  const [importProgress,setImportProgress]=useState("");
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [lastBatchId, setLastBatchId] = useState<string | null>(null);
  const [exportingZip, setExportingZip] = useState(false);

  const availableMonths = useMemo(() => {
    const set = new Set<string>([defaultMonth]);
    for (const e of expenses) {
      if (e.transaction_date?.length >= 7) set.add(e.transaction_date.slice(0, 7));
    }
    for (const t of statementTxns) {
      if (t.txn_time?.length >= 7) set.add(t.txn_time.slice(0, 7));
    }
    return Array.from(set).sort().reverse().slice(0, 12);
  }, [defaultMonth, expenses, statementTxns]);

  const summary = useMemo(
    () =>
      computeMonthlyCloseSummary({
        month: selectedMonth,
        expenses,
        statementTxns,
        primaryCurrency,
        rates,
      }),
    [selectedMonth, expenses, statementTxns, primaryCurrency, rates]
  );

  const closure = useMemo(
    () => monthlyClosures.find((c) => c.month === selectedMonth) ?? null,
    [monthlyClosures, selectedMonth]
  );

  const attachmentTargets = receiptAttachmentTargets(summary, expenses);
  const reconciliation = summary.report.statementResults;
  const ledgerOnlyExpenses = summary.report.ledgerOnlyExpenses;

  const autoMatched = reconciliation.filter((r) => r.confirmed);
  const amountMismatches = reconciliation.filter(
    (r) => r.bucket === "amount_mismatch"
  );
  const pendingReview = reconciliation.filter(
    (r) => r.bucket === "pending_review" || (r.bucket === "auto_matched" && !r.confirmed)
  );
  const missingReceipts = reconciliation.filter(
    (r) => r.bucket === "unmatched" && r.txn.direction === "out" && r.txn.suggested_type !== "transfer"
  );

  const pendingIncoming = statementTxns.filter(t=>t.txn_time.startsWith(selectedMonth) &&
    (t.match_status==="unmatched" || t.match_status==="pending") &&
    (t.direction==="in" || t.suggested_type==="transfer"));
  const saveStatement = async (txn:StatementTxn,values:ExpenseFormValues)=>{
    setStatementError("");setStatementSaving(true);
    try {
      if ((txn.direction==="in" && values.type==="expense") || (txn.direction==="out" && (values.type==="income"||values.type==="refund")) ||
          (values.type==="transfer" ? (txn.direction==="in"?values.to_account_id!==txn.account_id:values.account_id!==txn.account_id) : values.account_id!==txn.account_id) ||
          values.currency!==txn.currency || values.transaction_date!==txn.txn_time.slice(0,10) || Math.abs(values.total_amount-txn.amount)>0.005) {
        throw new Error(lang==="en"?"Keep the statement account, direction, currency and amount consistent.":"请保持流水的账户、方向、币种及金额一致。");
      }
      await db.transaction("rw",db.statement_txns,db.expenses,db.sync_queue,async()=>{
        const current=await db.statement_txns.get(txn.id);
        if(!current || current.match_status==="matched" || current.match_status==="ignored") throw new Error("Statement already processed");
        // Match the opposite leg of a previously logged own-account transfer rather than adding another.
        const candidates=await db.expenses.filter(e=>!e.is_deleted && e.status==="confirmed" &&
          (e.user_id===userId || e.user_id==="local") && (e.ledger_id??"local-default")===activeLedgerId &&
          (e.type??"expense")===(values.type??"expense") && e.account_id===values.account_id && (values.type==="transfer"?e.to_account_id===values.to_account_id:e.merchant_name.trim().toLowerCase()===values.merchant_name.trim().toLowerCase()) &&
          e.currency===values.currency && e.total_amount===values.total_amount && e.transaction_date===values.transaction_date).toArray();
        if(candidates.length>1) throw new Error(lang==="en"?"Multiple identical entries; review the ledger first.":"存在多笔相同账目，请先核对账本。");
        if(candidates[0] && await db.statement_txns.filter(t=>t.matched_expense_id===candidates[0].id && t.account_id===txn.account_id && t.direction===txn.direction && t.match_status==="matched").count()) throw new Error(lang==="en"?"An identical entry is already linked; check for duplicate statement rows.":"已有相同账目关联此账户流水，请核对是否重复。");
        const exp=candidates[0]??await localCreateExpense({...values,ledger_id:activeLedgerId,import_batch_id:txn.import_batch_id,match_status:"matched",status:"confirmed"}, {userId,cloudSyncEnabled});
        await db.statement_txns.update(txn.id,{matched_expense_id:exp.id,match_score:100,match_status:"matched",suggested_type:values.type??"expense"});
      });
      setEditingStatement(null);
      if(cloudSyncEnabled && isOnline) void triggerSync();
    } catch(err){setStatementError(err instanceof Error?err.message:"Save failed");}
    finally {setStatementSaving(false);}
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || parsingPdf || importing) return;
    setImportNotice(null);
    setParsedPreview(null);
    setCoverageReviewed(false);
    setParsingPdf(true);
    setImportProgress("");
    try {
      const currency=accounts.find(a=>a.id===targetAccountId)?.currency??primaryCurrency;
      const parsed = isPdfFile(file)
        ? await importPdfStatement(file,currency,dateOrder,(done,total)=>setImportProgress(`${done}/${total}`))
        : await parseStatementFile(file,currency,dateOrder);
      if(!parsed.rows.length)throw new Error(lang==="en"?"No valid transactions. Check the date format and source file.":"没有有效流水，请检查文件格式及日期顺序。");
      setParsedPreview(parsed);
      setPreviewLedger(activeLedgerId);
      if(parsed.source==="alipay"&&accounts.some(a=>a.id==="acc-alipay"))setTargetAccountId("acc-alipay");
      if(parsed.source==="wechat"&&accounts.some(a=>a.id==="acc-wechat"))setTargetAccountId("acc-wechat");
    } catch(err) {
      setImportNotice(err instanceof Error?err.message:lang==="en"?"Import failed.":"导入失败。");
    } finally {setParsingPdf(false);setImportProgress("");}
  };

  const handleConfirmImport = async (
    mode: "reconcile_pool" | "direct_expenses"
  ) => {
    if (!parsedPreview || parsedPreview.rows.length === 0 || importing || parsingPdf) return;
    if(previewLedger!==activeLedgerId){setParsedPreview(null);setImportNotice(lang==="en"?"Ledger changed; reselect the file.":"账本已切换，请重新选择文件。");return;}
    if(!accounts.some(a=>a.id===targetAccountId)){setImportNotice(lang==="en"?"Select the statement account first.":"请先选择此账单所属账户。");return;}
    if((parsedPreview.skippedCount>0||parsedPreview.coverage?.some(p=>p.rows===0))&&!coverageReviewed){setImportNotice(lang==="en"?"Review skipped rows and empty pages before importing.":"请先核对跳过行和无流水页面。");return;}
    if (parsedPreview.rows.some(r=>r.direction_uncertain)) { setImportNotice(lang==="en"?"Confirm every uncertain transaction direction first.":"请先确认所有方向不明的流水。"); return; }
    setImporting(true);
    setImportNotice(null);
    const batchId = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
    let freshRows:ParsedBillResult["rows"]=[];
    await db.transaction("rw", db.statement_txns, db.expenses, db.sync_queue, async () => {
    const existing=await db.statement_txns.filter(t=>t.ledger_id===activeLedgerId&&t.account_id===targetAccountId).toArray();
    freshRows=filterFreshStatementRows(parsedPreview.rows,existing,targetAccountId);
    const txnsToInsert: StatementTxn[] = freshRows.map(({direction_uncertain, ...r}) => {
      if(direction_uncertain) throw new Error("Unconfirmed statement direction");
      return {
      ...r,
      suggested_type:r.suggested_type??suggestStatementType(r.direction,r.merchant+" "+(r.raw_note??"")),
      id: crypto.randomUUID(),
      ledger_id: activeLedgerId,
      account_id: targetAccountId,
      import_batch_id: batchId,
      created_at: now,
      };
    });

    await db.statement_txns.bulkPut(txnsToInsert);

    if (mode === "direct_expenses") {
      const priorExpenses=await db.expenses.filter(e=>!e.is_deleted&&e.status==="confirmed"&&(e.ledger_id??"local-default")===activeLedgerId&&(e.user_id==="local"||e.user_id===userId)&&e.account_id===targetAccountId).toArray();
      for (const txn of txnsToInsert) {
        if (txn.suggested_type==="transfer") continue; // Require both accounts in separate review.
        const txType=txn.suggested_type??suggestStatementType(txn.direction,txn.merchant+" "+(txn.raw_note??""));
        if (priorExpenses.some(e=>!e.is_deleted && e.status==="confirmed" && e.account_id===txn.account_id && e.transaction_date===txn.txn_time && e.currency===txn.currency && e.total_amount===txn.amount && (e.type??"expense")===txType && e.merchant_name.trim().toLowerCase()===txn.merchant.trim().toLowerCase())) continue; // review potential duplicates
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
            ledger_id: activeLedgerId,
            type: txType,
            category_id: txType==="income"?incomeCategoryId(suggestIncomeKey(txn.merchant+" "+(txn.raw_note??""))):undefined,
            account_id: txn.account_id,
            merchant_name: txn.merchant,
            transaction_date: txn.txn_time,
            total_amount: txn.amount,
            currency: txn.currency,
            fx_rate:
              txn.amount > 0 ? Number((baseAmt / txn.amount).toFixed(6)) : 1,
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

    });
    if(cloudSyncEnabled && isOnline) void triggerSync();
    if(freshRows.length) setLastBatchId(batchId);
    markTaskDone("first_import");
    setParsedPreview(null);
    setImportNotice(
      lang === "en"
        ? `Imported ${freshRows.length} rows (${parsedPreview.rows.length - freshRows.length} duplicates skipped).`
        : `成功导入 ${freshRows.length} 条流水（自动跳过 ${parsedPreview.rows.length - freshRows.length} 条重复记录）。`
    );
    } catch(err){setImportNotice(err instanceof Error?err.message:"Import failed.");}
    finally {setImporting(false);}
  };

  const handleUndoLastBatch = async () => {
    if (!lastBatchId) return;
    await db.transaction("rw", db.statement_txns, db.expenses, db.receipt_images, db.sync_queue, async () => {
      const rows = await db.expenses.where("import_batch_id").equals(lastBatchId).toArray();
      for (const row of rows) await localDeleteExpense(row.id, cloudSyncEnabled);
      await db.statement_txns.where("import_batch_id").equals(lastBatchId).delete();
    });
    setLastBatchId(null);
    setImportNotice(
      lang === "en" ? "Last import batch undone." : "已撤销上一次导入批次。"
    );
  };

  const handleLinkMatch = async (
    txnId: string,
    expenseIds: string[],
    score: number,
    reason?: string
  ) => {
    await db.transaction("rw", db.statement_txns, db.expenses, db.sync_queue, async () => {
      for (const eid of expenseIds) {
        if (!await localUpdateExpense(eid, {match_status: "matched"}, cloudSyncEnabled)) throw new Error("Missing expense");
      }
      await db.statement_txns.update(txnId, {
        matched_expense_id: expenseIds[0], matched_expense_ids: expenseIds,
        match_reason: reason, match_score: score, match_status: "matched",
      });
    });
  };

  const handleResolveMismatch = async (
    txn: StatementTxn,
    expenseId: string,
    useStatementAmount: boolean,
    score: number,
    reason?: string
  ) => {
    await db.transaction("rw", db.statement_txns, db.expenses, db.sync_queue, async () => {
      if (!await localUpdateExpense(expenseId, {
        ...(useStatementAmount ? {total_amount: txn.amount} : {}), match_status: "matched",
      }, cloudSyncEnabled)) throw new Error("Missing expense");
      await db.statement_txns.update(txn.id, {
        matched_expense_id: expenseId, matched_expense_ids: [expenseId],
        match_reason: reason, match_score: score, match_status: "matched",
      });
    });
  };

  const handleIgnoreLedgerOnly = async (expenseId: string) => {
    await localUpdateExpense(expenseId, {match_status: "ignored"}, cloudSyncEnabled);
  };

  const handleLogMissingTxn = async (txn: StatementTxn) => {
    const applied = applyRules(
      {
        merchant_name: txn.merchant,
        total_amount: txn.amount,
        account_id: txn.account_id,
        category: "other",
        tags: [txn.source, "missing-receipt"],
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
        ledger_id: activeLedgerId,
        type: txn.direction === "in" ? "income" : "expense",
        account_id: txn.account_id,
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
        status: "confirmed",
      },
      { userId, cloudSyncEnabled }
    );
    await db.statement_txns.update(txn.id, {
      matched_expense_id: exp.id,
      match_score: 100,
      match_status: "matched",
    });
  };

  const handleCloseMonth = async () => {
    if (activeLedgerId === "sandbox") return;
    const rec = buildMonthlyClosureRecord(summary);
    await db.monthly_closures.put(rec);
    markTaskDone("first_month_close");
  };

  const handleExportMonthPack = async () => {
    const monthExps = expenses.filter((e) =>
      (e.transaction_date || "").startsWith(selectedMonth)
    );
    if (monthExps.length === 0) return;
    setExportingZip(true);
    try {
      await exportReimbursementZip(monthExps, selectedMonth);
    } finally {
      setExportingZip(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Month Picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {lang === "en"
              ? "Monthly Close & Reconciliation"
              : "月结与对账中心"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {lang === "en"
              ? "Import statements, resolve only exceptions, and close the month with a verified evidence snapshot."
              : "三步完成月结：导入账单→ 只处理异常与缺票 → 确认关账保存当月凭证快照。"}
          </p>
        </div>

        <Select value={selectedMonth} onValueChange={setSelectedMonth}>
          <SelectTrigger className="w-36 h-9 font-mono text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {availableMonths.map((m) => (
              <SelectItem key={m} value={m} className="font-mono text-xs">
                {m}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* L2-1 Import Checklist (shown before first import) */}
      <TaskChecklist
        task="first_import"
        when={shouldShowImportChecklist(onboarding, {
          statementTxnCount: statementTxns.length,
        })}
        title={lang === "en" ? "Tidy up this month's statement" : "整理这个月的账单"}
        items={[
          {
            label:
              lang === "en"
                ? "Export a statement from your bank, Alipay, or WeChat"
                : "从银行 / 支付宝 / 微信导出月结单",
            done: Boolean(parsedPreview) || statementTxns.length > 0,
            action: (
              <Link
                href="/help#export"
                className="text-xs font-medium underline underline-offset-2 text-foreground"
              >
                {lang === "en" ? "How to export?" : "怎么导出？"}
              </Link>
            ),
          },
          {
            label:
              lang === "en"
                ? "Upload it below and verify row count & total"
                : "拖进下方上传框，核对笔数和总金额",
            done: statementTxns.length > 0,
          },
          {
            label:
              lang === "en"
                ? "Match statements and spot expenses without receipts"
                : "查看哪些消费还没留票，一键补录或标记",
            done: Boolean(closure),
          },
        ]}
      />

      {/* L2-2 Monthly Close 3-Bucket Explainer Coach */}
      <CoachCard
        task="first_month_close"
        when={shouldShowCloseCoach(onboarding, {
          hasReconcileBuckets: reconciliation.length > 0,
        })}
        title={
          lang === "en"
            ? "How to clear the 3 exception buckets"
            : "这次核对发现的 3 类情况怎么处置"
        }
      >
        <ul className="space-y-1 text-muted-foreground">
          <li>
            • <strong className="text-foreground">{lang === "en" ? "On statement, no receipt" : "账单有、你没留票"}</strong>
            <TermTip term="gap" />：
            {lang === "en"
              ? "Log it in 1 tap or mark as no receipt needed."
              : "点「补录」记入账本，或补拍对应凭证。"}
          </li>
          <li>
            • <strong className="text-foreground">{lang === "en" ? "Receipt exists, not on statement" : "票有、账单没有"}</strong>：
            {lang === "en"
              ? "Usually cash or another card — tap Mark Checked."
              : "通常是现金消费或另一张卡，核对后点「标记已核对」。"}
          </li>
          <li>
            • <strong className="text-foreground">{lang === "en" ? "Amount doesn't match" : "金额对不上"}</strong>：
            {lang === "en"
              ? "Pick 'Use Statement' (adds tip/FX) or 'Keep Receipt'."
              : "小费/汇率差直接选「以账单为准」或「保留小票金额」。"}
          </li>
        </ul>
      </CoachCard>

      {/* One-Sentence Monthly Close Status Banner */}
      <Card className="border-border bg-secondary/40 py-4 gap-2">
        <CardContent className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold">
                {lang === "en"
                  ? `${summary.monthLabelEn} Evidence Status`
                  : `${summary.monthLabelZh} 账单凭证状态`}
              </span>
              {closure ? (
                <Badge
                  variant="outline"
                  className="border-emerald-300 bg-emerald-50 text-emerald-700 text-[10px]"
                >
                  {lang === "en" ? "Closed" : "已关账"}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-[10px]">
                  {lang === "en" ? "Open" : "待关账"}
                </Badge>
              )}
            </div>
            <p className="text-sm">
              {lang === "en"
                ? `${summary.totalCount} total, ${summary.matchedCount} ${summary.hasStatements ? "confirmed matches" : "with proof"} (${summary.evidenceCoveragePct}% proof coverage); ${summary.pendingCount} pending, including ${summary.missingReceiptCount} missing receipts (${formatMoney(summary.missingReceiptAmount, primaryCurrency)}).`
                : `共 ${summary.totalCount} 笔，${summary.hasStatements ? "已确认关联" : "已有凭证"} ${summary.matchedCount} 笔（凭证覆盖率 ${summary.evidenceCoveragePct}%）；还有 ${summary.pendingCount} 笔待处理，其中 ${summary.missingReceiptCount} 笔缺少凭证，涉及 ${formatMoney(summary.missingReceiptAmount, primaryCurrency)}。`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="outline"
              disabled={exportingZip}
              onClick={() => void handleExportMonthPack()}
              className="h-8 gap-1.5 text-xs"
            >
              {exportingZip ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Archive className="h-3.5 w-3.5" />
              )}
              {lang === "en" ? "Month Receipt ZIP" : "导出本月凭证包"}
            </Button>
            <Button
              size="sm"
              onClick={() => void handleCloseMonth()}
              disabled={activeLedgerId === "sandbox"}
              className="h-8 gap-1.5 text-xs"
            >
              <Lock className="h-3.5 w-3.5" />
              {closure
                ? lang === "en"
                  ? "Update Close Snapshot"
                  : "更新关账快照"
                : lang === "en"
                  ? "Confirm Close Month"
                  : "确认本月关账"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Step 1: Unified CSV + PDF Statement Upload */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <FileText className="h-4 w-4" />
            {lang === "en"
              ? "Step 1 · Import Statement"
              : "第 1 步 · 导入本月账单"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? "CSV / TSV / XLSX / OFX / QFX / QIF / PDF. Choose the source account and review all rows before importing."
              : "支持 CSV、TSV、XLSX、OFX/QFX、QIF、PDF。请选择账单所属账户和日期顺序，并核对所有流水。"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Select value={targetAccountId} onValueChange={v=>{setTargetAccountId(v);setParsedPreview(null);}} disabled={parsingPdf||importing}>
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((acc) => (
                  <SelectItem key={acc.id} value={acc.id}>
                    {acc.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={dateOrder} onValueChange={v=>{setDateOrder(v as DateOrder);setParsedPreview(null);}} disabled={parsingPdf||importing}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="dmy">DD/MM/YYYY (HK)</SelectItem><SelectItem value="mdy">MM/DD/YYYY (US)</SelectItem></SelectContent>
            </Select>
            <label className="relative inline-flex cursor-pointer items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 overflow-hidden">
              {parsingPdf ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin pointer-events-none" />
              ) : (
                <Upload className="h-3.5 w-3.5 pointer-events-none" />
              )}
              <span className="pointer-events-none">
                {parsingPdf
                  ? lang === "en"
                    ? "Reading statement..."
                    : "正在解析账单..."
                  : lang === "en"
                    ? "Choose statement file"
                    : "选择账单文件"}
              </span>
              <input
                type="file"
                accept=".csv,.tsv,.txt,.xlsx,.ofx,.qfx,.qif,.pdf,text/csv,text/plain,application/pdf"
                onChange={handleFileUpload}
                className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
                disabled={parsingPdf||importing}
              />
            </label>

            {lastBatchId && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleUndoLastBatch}
                className="h-8 gap-1.5 text-xs"
              >
                <Undo2 className="h-3.5 w-3.5" />
                {lang === "en" ? "Undo Last Import" : "撤销上次导入"}
              </Button>
            )}
          </div>

          {importProgress && <p className="text-xs text-muted-foreground">{lang==="en"?"PDF pages processed":"已处理 PDF 页数"}: {importProgress}</p>}
          {importNotice && (
            <p className="rounded-lg bg-secondary px-3 py-2 text-xs font-medium">
              {importNotice}
            </p>
          )}

          {parsedPreview && (
            <div className="space-y-3 rounded-xl border border-border p-4 bg-secondary/30">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="uppercase text-[10px]">
                    {parsedPreview.format??parsedPreview.source}
                  </Badge>
                  <span className="text-sm font-medium">
                    {lang === "en"
                      ? `Parsed ${parsedPreview.rows.length} rows (skipped ${parsedPreview.skippedCount})`
                      : `解析出 ${parsedPreview.rows.length} 条有效流水（跳过 ${parsedPreview.skippedCount} 条无效行）`}
                  </span>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={importing||parsingPdf}
                    onClick={() => void handleConfirmImport("reconcile_pool")}
                    className="h-8 text-xs"
                  >
                    {lang === "en"
                      ? "Import for Matching"
                      : "仅导入对账池"}
                  </Button>
                  <Button
                    size="sm"
                    disabled={importing||parsingPdf}
                    onClick={() => void handleConfirmImport("direct_expenses")}
                    className="h-8 text-xs"
                  >
                    {lang === "en"
                      ? "Import & Log Directly"
                      : "导入并直接入账"}
                  </Button>
                </div>
              </div>

              <p className="text-xs text-muted-foreground">{lang==="en"?"Check each suggested type. Transfers remain pending until both accounts are confirmed.":"请核对每笔收支类型；本人账户转账将保留待确认，补全双方账户后入账。"}</p>
              {parsedPreview.coverage && <div className="text-xs space-y-1"><p>{lang==="en"?"Review every page, including pages with zero rows:":"请核对每页结果（包括零流水页面）："} {parsedPreview.coverage.length}</p><p className="text-muted-foreground">{parsedPreview.coverage.map(p=>`${p.label}: ${p.rows} (${p.method})`).join(" · ")}</p></div>}
              {parsedPreview.skippedRows?.length ? <details className="text-xs text-muted-foreground"><summary>{lang==="en"?"Skipped row details":"查看跳过行明细"}</summary><ul className="max-h-32 overflow-y-auto">{parsedPreview.skippedRows.map((r,i)=><li key={i}>{lang==="en"?"Row":"行"} {r.row}: {r.reason}</li>)}</ul></details>:null}
              {parsedPreview.skippedCount>0 && <p className="text-xs text-amber-700 dark:text-amber-400">{lang==="en"?"Some input rows were skipped. Compare the preview with your source before confirming.":"部分输入行未导入，请与原文件核对后再确认。"}</p>}
              {(parsedPreview.skippedCount>0||parsedPreview.coverage?.some(p=>p.rows===0))&&<label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={coverageReviewed} onChange={e=>setCoverageReviewed(e.target.checked)}/>{lang==="en"?"I reviewed skipped rows / zero-row pages against the source.":"已与原始账单核对跳过行及无流水页面。"}</label>}
              <div className="max-h-80 overflow-y-auto divide-y divide-border rounded-lg border border-border bg-card text-xs">
                {parsedPreview.rows.map((r,index) => (
                  <div
                    key={r.external_id+":"+index}
                    className="flex items-center justify-between px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="font-medium truncate">{r.merchant}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">
                        {r.txn_time}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-medium shrink-0">{r.direction_uncertain?"?":r.direction==="in"?"+":"-"}{formatMoney(r.amount,r.currency)}</span>
                      {<Select value={r.direction_uncertain?"unknown":r.direction} onValueChange={v=>setParsedPreview(prev=>prev?{...prev,rows:prev.rows.map((row,i)=>i===index?{...row,direction:v as "in"|"out",direction_uncertain:false,suggested_type:row.suggested_type==="transfer"?"transfer":suggestStatementType(v as "in"|"out",row.merchant+" "+(row.raw_note??""))}:row)}:null)}><SelectTrigger className="w-24 h-8 text-xs"><SelectValue placeholder={lang==="en"?"Direction?":"\u786e\u8ba4\u65b9\u5411"} /></SelectTrigger><SelectContent><SelectItem value="in">{lang==="en"?"Incoming":"\u8f6c\u5165"}</SelectItem><SelectItem value="out">{lang==="en"?"Outgoing":"\u8f6c\u51fa"}</SelectItem></SelectContent></Select>}
                      <Select value={r.suggested_type??suggestStatementType(r.direction,r.merchant)} onValueChange={v=>setParsedPreview(prev=>prev?{...prev,rows:prev.rows.map((row,i)=>i===index?{...row,suggested_type:v as TransactionType}:row)}:null)}>
                        <SelectTrigger className="w-24 h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>{(r.direction==="in"?[["income","收入","Income"],["refund","退款","Refund"],["transfer","转账","Transfer"]]:[["expense","支出","Expense"],["transfer","转账","Transfer"]]).map(([id,zh,en])=><SelectItem key={id} value={id}>{lang==="en"?en:zh}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Step 2: 4-KPI Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card className="border-border shadow-none">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground">
              {lang === "en" ? "Matched" : "已对上"}
            </p>
            <p className="text-2xl font-semibold font-mono text-emerald-600">
              {autoMatched.length}
            </p>
          </CardContent>
        </Card>
        <Card className="border-border shadow-none">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground">
              {lang === "en" ? "Amount Mismatch" : "金额有差异"}
            </p>
            <p className="text-2xl font-semibold font-mono text-orange-600">
              {amountMismatches.length}
            </p>
          </CardContent>
        </Card>
        <Card className="border-border shadow-none">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground">
              {lang === "en" ? "Missing Receipt" : "缺小票（仅账单有）"}
            </p>
            <p className="text-2xl font-semibold font-mono text-rose-600">
              {summary.missingReceiptCount}
            </p>
          </CardContent>
        </Card>
        <Card className="border-border shadow-none">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground">
              {lang === "en" ? "Ledger Only" : "仅账本有（现金/未入账）"}
            </p>
            <p className="text-2xl font-semibold font-mono text-sky-600">
              {ledgerOnlyExpenses.length}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Amount Mismatches with Explainable Reasons */}
      {amountMismatches.length > 0 && (
        <Card className="border-orange-300 shadow-none">
          <CardHeader>
            <CardTitle className="text-base text-orange-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4" />
              {lang === "en"
                ? `Amount Differences (${amountMismatches.length})`
                : `金额差异待确认（${amountMismatches.length}）`}
            </CardTitle>
            <CardDescription>
              {lang === "en"
                ? "Merchant and date align, but the total differs. Choose which amount to keep."
                : "商户与日期一致但金额不同，已标出差异原因，请选择以哪方金额为准。"}
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            {amountMismatches.map((item) => (
              <div
                key={item.txn.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-3 text-sm"
              >
                <div>
                  <p className="font-medium">{item.txn.merchant}</p>
                  <p className="text-xs text-muted-foreground font-mono">
                    {lang === "en" ? "Statement" : "账单"}:{" "}
                    {formatMoney(item.txn.amount, item.txn.currency)} ·{" "}
                    {lang === "en" ? "Receipt" : "小票"}:{" "}
                    {item.bestExpense
                      ? formatMoney(
                          item.bestExpense.total_amount,
                          item.bestExpense.currency
                        )
                      : "-"}
                  </p>
                  {(item.reasonZh || item.reasonEn) && (
                    <p className="text-xs text-orange-700 mt-0.5">
                      {lang === "en" ? item.reasonEn : item.reasonZh}
                    </p>
                  )}
                </div>
                {item.bestExpense && (
                  <div className="flex gap-1.5 shrink-0">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void handleResolveMismatch(
                          item.txn,
                          item.bestExpense!.id,
                          true,
                          item.score,
                          lang === "en" ? item.reasonEn : item.reasonZh
                        )
                      }
                      className="h-7 text-xs"
                    >
                      {lang === "en" ? "Use Statement" : "以账单为准"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void handleResolveMismatch(
                          item.txn,
                          item.bestExpense!.id,
                          false,
                          item.score,
                          lang === "en" ? item.reasonEn : item.reasonZh
                        )
                      }
                      className="h-7 text-xs"
                    >
                      {lang === "en" ? "Keep Receipt" : "保留小票金额"}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Pending Review & Many-to-One Combo Matches */}
      {pendingReview.length > 0 && (
        <Card className="border-amber-300 shadow-none">
          <CardHeader>
            <CardTitle className="text-base text-amber-800 flex items-center gap-2">
              <Layers className="h-4 w-4" />
              {lang === "en"
                ? `Suggested & Combo Matches (${pendingReview.length})`
                : `待确认与组合匹配（${pendingReview.length}）`}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            {pendingReview.map((item) => {
              const targetIds = item.comboExpenses?.length
                ? item.comboExpenses.map((e) => e.id)
                : item.bestExpense
                  ? [item.bestExpense.id]
                  : [];
              return (
                <div
                  key={item.txn.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-3 text-sm"
                >
                  <div className="space-y-0.5">
                    <p className="font-medium">
                      {item.txn.merchant} ·{" "}
                      <span className="font-mono">
                        {formatMoney(item.txn.amount, item.txn.currency)}
                      </span>
                    </p>
                    <p className="text-xs text-amber-800">
                      {lang === "en" ? item.reasonEn : item.reasonZh}
                    </p>
                    {item.comboExpenses?.length ? (
                      <p className="text-xs text-muted-foreground font-mono">
                        {item.comboExpenses
                          .map(
                            (e) =>
                              `${e.merchant_name} (${formatMoney(e.total_amount, e.currency)})`
                          )
                          .join(" + ")}
                      </p>
                    ) : (
                      item.bestExpense && (
                        <p className="text-xs text-muted-foreground">
                          → {item.bestExpense.merchant_name} (
                          {item.bestExpense.transaction_date})
                        </p>
                      )
                    )}
                  </div>
                  {targetIds.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void handleLinkMatch(
                          item.txn.id,
                          targetIds,
                          item.score,
                          lang === "en" ? item.reasonEn : item.reasonZh
                        )
                      }
                      className="h-8 gap-1 text-xs shrink-0"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      {item.comboExpenses?.length
                        ? lang === "en"
                          ? "Confirm Combo Match"
                          : "确认组合匹配"
                        : lang === "en"
                          ? "Confirm Match"
                          : "确认关联"}
                    </Button>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {attachmentTargets.length > 0 && (
        <Card className="border-amber-200 shadow-none">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <FileText className="h-4 w-4" />
              {lang === "en" ? `Logged, awaiting receipts (${attachmentTargets.length})` : `已记账，待补凭证（${attachmentTargets.length}）`}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            {attachmentTargets.map(expense => (
              <div key={expense.id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium">{expense.merchant_name}</p>
                  <p className="font-mono text-xs text-muted-foreground">{expense.transaction_date} · {formatMoney(expense.total_amount, expense.currency)}</p>
                </div>
                <ReceiptAttachment expense={expense} />
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {pendingIncoming.length>0 && <Card className="shadow-none">
        <CardHeader><CardTitle className="text-base">{lang==="en"?"Incoming & transfer review":"收入与转账待确认"} ({pendingIncoming.length})</CardTitle></CardHeader>
        <CardContent className="space-y-3">{pendingIncoming.map(txn=><div key={txn.id} className="border-b border-border pb-3 space-y-2">
          <div className="flex items-center justify-between gap-2"><div><p className="text-sm font-medium">{txn.merchant}</p><p className="text-xs text-muted-foreground">{txn.txn_time} · {formatMoney(txn.amount,txn.currency)}</p></div>
            <Button size="sm" variant="outline" onClick={()=>{setEditingStatement(txn);setStatementError("");}}>{lang==="en"?"Review":"核对入账"}</Button></div>
          {editingStatement?.id===txn.id && <div className="space-y-2">
            {statementError && <p role="alert" className="text-xs text-destructive">{statementError}</p>}
            <ExpenseForm key={txn.id} initialValues={{type:txn.suggested_type??suggestStatementType(txn.direction,txn.merchant),account_id:txn.suggested_type==="transfer"&&txn.direction==="in"?undefined:txn.account_id,to_account_id:txn.direction==="in"?txn.account_id:null,
              merchant_name:txn.merchant,total_amount:txn.amount,currency:txn.currency,transaction_date:txn.txn_time.slice(0,10),category:"other",category_id:incomeCategoryId(suggestIncomeKey(txn.merchant)),notes:txn.raw_note??""}}
              submitLabel={lang==="en"?"Confirm & log":"确认入账"} isSubmitting={statementSaving} onSubmit={values=>saveStatement(txn,values)}
              extraActions={<Button type="button" variant="ghost" onClick={()=>setEditingStatement(null)}>{lang==="en"?"Cancel":"取消"}</Button>}/>
          </div>}
        </div>)}</CardContent>
      </Card>}

      {/* Missing Receipts */}
      {missingReceipts.length > 0 && (
        <Card className="border-rose-200 shadow-none">
          <CardHeader>
            <CardTitle className="text-base text-rose-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4" />
              {lang === "en"
                ? `Missing Receipts (${missingReceipts.length})`
                : `缺票流水（${missingReceipts.length} 笔未找到对应小票）`}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            {missingReceipts.slice(0, 30).map((item) => (
              <div
                key={item.txn.id}
                className="flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium truncate">{item.txn.merchant}</p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {item.txn.txn_time} ·{" "}
                    {formatMoney(item.txn.amount, item.txn.currency)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleLogMissingTxn(item.txn)}
                  className="h-7 gap-1 text-xs shrink-0"
                >
                  <PlusCircle className="h-3.5 w-3.5" />
                  {lang === "en" ? "Log Expense" : "补录"}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Ledger-Only Expenses */}
      {ledgerOnlyExpenses.length > 0 && (
        <Card className="border-sky-200 shadow-none">
          <CardHeader>
            <CardTitle className="text-base text-sky-800 flex items-center gap-2">
              <AlertCircle className="h-4 w-4" />
              {lang === "en"
                ? `Ledger-Only Expenses (${ledgerOnlyExpenses.length})`
                : `仅账本有、账单未出现（${ledgerOnlyExpenses.length} 笔）`}
            </CardTitle>
            <CardDescription>
              {lang === "en"
                ? "Likely cash payments, another card, or pending settlement."
                : "通常是现金支付、另一张卡扣款，或银行尚未入账。"}
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            {ledgerOnlyExpenses.slice(0, 20).map((exp) => (
              <div
                key={exp.id}
                className="flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium truncate">{exp.merchant_name}</p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {exp.transaction_date} ·{" "}
                    {formatMoney(exp.total_amount, exp.currency)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleIgnoreLedgerOnly(exp.id)}
                  className="h-7 text-xs shrink-0 text-muted-foreground"
                >
                  {lang === "en" ? "Mark Checked" : "标记已核对"}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Closed Month History */}
      {monthlyClosures.length > 0 && (
        <Card className="border-border shadow-none">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              {lang === "en" ? "Closed Month Snapshots" : "已关账月份归档"}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border text-xs">
            {monthlyClosures.map((c) => (
              <div
                key={c.month}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold">{c.month}</span>
                  <Badge variant="outline" className="text-[10px]">
                    {c.evidence_coverage_pct}%{" "}
                    {lang === "en" ? "verified" : "有凭证"}
                  </Badge>
                </div>
                <span className="text-muted-foreground font-mono">
                  {c.matched_count}/{c.total_count} ·{" "}
                  {lang === "en" ? "Missing" : "缺票"} {c.missing_receipt_count} (
                  {formatMoney(c.missing_receipt_amount, c.currency)})
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
