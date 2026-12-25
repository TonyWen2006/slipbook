"use client";

import { LocalReceiptImage } from "@/components/expenses/LocalReceiptImage";
import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Camera,
  ImagePlus,
  Loader2,
  RotateCcw,
  CheckCircle2,
  PenLine,
  RefreshCw,
  AlertTriangle,
  WifiOff,
  Zap,
  Inbox,
  ChevronDown,
  ChevronUp,
  ArrowRight,
} from "lucide-react";
import { CoachCard } from "@/components/onboarding/CoachCard";
import {
  logOnboardEvent,
  markTaskDone,
  shouldShowFirstScanCoach,
} from "@/lib/onboarding";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  ExpenseForm,
  type ExpenseFormValues,
} from "@/components/expenses/ExpenseForm";
import {
  BatchExpenseEditor,
  type BatchRow,
} from "@/components/expenses/BatchExpenseEditor";
import { resolveStatementAccount, applyStatementAccount } from "@/lib/statement-flow";
import { extractedType, incomeCategoryId } from "@/lib/income";
import { QuickVoiceLog } from "@/components/scan/QuickVoiceLog";
import {
  compressReceiptImage,
  type CompressedImage,
} from "@/lib/image-compression";
import { fetchAiEndpoint } from "@/lib/api-client";
import { consumeSharedReceiptImage } from "@/lib/share-cache";
import {
  db,
  localCreateBatchExpenses,
  localCreateExpense,
  localUpdateExpense,
} from "@/lib/db/dexie";
import {
  computeBlobSha256,
  findDuplicateByFields,
  findDuplicateByImageHash,
} from "@/lib/duplicate-detection";
import { computePerceptualDHash } from "@/lib/perceptual-hash";
import { isPdfFile, renderPdfToImageFile } from "@/lib/pdf-to-image";
import { verifyReceiptMath, type ReceiptMathCheck } from "@/lib/receipt-math";
import { applyRules } from "@/lib/rules-engine";
import { convertAmount } from "@/lib/exchange-rates";
import {
  formatMoney,
  getTodayISO,
  type ReceiptExtractionResult,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

type ScanStage = "idle" | "processing" | "review" | "saved";
const CLIENT_PROMPT_VERSION = "v2.5";

function ScanPageContent() {
  const { t, lang } = useI18n();
  const {
    isOnline,
    userId,
    cloudSyncEnabled,
    primaryCurrency,
    rates,
    triggerSync,
    activeLedgerId,
    onboarding,
    recheckStoragePersisted,
  } = useLocalApp();
  const searchParams = useSearchParams();

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const albumInputRef = useRef<HTMLInputElement>(null);
  const shareConsumedRef = useRef(false);

  const [stage, setStage] = useState<ScanStage>("idle");
  const [statusText, setStatusText] = useState("");
  const [sharedNotice, setSharedNotice] = useState(false);
  const [cacheHit, setCacheHit] = useState(false);
  const [compressed, setCompressed] = useState<CompressedImage | null>(null);
  const [imageHash, setImageHash] = useState<string | null>(null);
  const [perceptualHash, setPerceptualHash] = useState<string | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [mathCheck, setMathCheck] = useState<ReceiptMathCheck | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const [autoDraftId, setAutoDraftId] = useState<string | null>(null);
  const [routedToInboxReason, setRoutedToInboxReason] = useState<string | null>(null);
  const [quickConfirmMode, setQuickConfirmMode] = useState(false);
  const [showFullForm, setShowFullForm] = useState(false);
  const [savedRealCount, setSavedRealCount] = useState<number>(1);
  const [lastSavedSummary, setLastSavedSummary] = useState<{
    merchant: string;
    amount: number;
    currency: string;
  } | null>(null);
  const [formKey, setFormKey] = useState(0);

  const [initialValues, setInitialValues] = useState<
    Partial<ExpenseFormValues>
  >({});
  const [uncertainFields, setUncertainFields] = useState<string[]>([]);
  const [batchRows, setBatchRows] = useState<BatchRow[] | null>(null);
  const [savedCount, setSavedCount] = useState(1);
  const [savedOfflinePending, setSavedOfflinePending] = useState(false);

  const [extractError, setExtractError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const populateExtractedList = useCallback(
    async (list: ReceiptExtractionResult[], img: CompressedImage, hash: string | null, dHash: string | null) => {
      const [rules,accounts,history] = await Promise.all([db.rules.toArray(),db.accounts.toArray(),db.expenses.filter(e=>!e.is_deleted && e.status==="confirmed" && e.type==="transfer" && (e.ledger_id??"local-default")===activeLedgerId && (e.user_id===userId||e.user_id==="local")).toArray()]);
      const statementId=resolveStatementAccount(list,accounts);

      if (list.length > 1) {
        setBatchRows(
          list.map((item) => {
            const ruled = applyRules(
              {
                merchant_name: item.merchant_name,
                total_amount: item.total_amount,
                category: item.category,
                tags: [],
              },
              rules
            );
            return applyStatementAccount({
              _key: crypto.randomUUID(),
              selected: true,
              type: extractedType(item),
              category_id: extractedType(item)==="income" ? incomeCategoryId(item.income_category) : undefined,
              merchant_name: item.merchant_name,
              transaction_date: item.date || getTodayISO(),
              total_amount: item.total_amount,
              currency: item.currency,
              category: ruled.category,
              subcategory_id: ruled.subcategory_id,
              account_id: ruled.account_id,
              statement_direction: item.statement_direction??"unknown",
              statement_account_id: statementId,
              items: item.items,
              notes: "",
              tags: ruled.tags,
              is_warranty: Boolean(item.is_warranty),
              warranty_months: item.warranty_months || 0,
              uncertainFields: item.uncertain_fields ?? [],
            },statementId,history,accounts);
          })
        );
        setFormKey((k) => k + 1);
        setStage("review");
      } else {
        const single = list[0];
        setBatchRows(null);

        if (single) {
          const dup = await findDuplicateByFields({
            merchant_name: single.merchant_name,
            transaction_date: single.date || getTodayISO(),
            total_amount: single.total_amount,
          });
          if (dup.isDuplicate && dup.matchedExpense) {
            setDuplicateWarning(
              lang === "en"
                ? `Possible duplicate: ${dup.matchedExpense.merchant_name} (${dup.matchedExpense.transaction_date}, ${formatMoney(dup.matchedExpense.total_amount, dup.matchedExpense.currency)}) already exists.`
                : `检测到疑似重复账单：本地已有 ${dup.matchedExpense.merchant_name}（${dup.matchedExpense.transaction_date}，${formatMoney(dup.matchedExpense.total_amount, dup.matchedExpense.currency)}）。`
            );
          }

          const ruled = applyRules(
            {
              merchant_name: single.merchant_name,
              total_amount: single.total_amount,
              category: single.category,
              tags: [],
            },
            rules
          );

          const mCheck = verifyReceiptMath(single);
          setMathCheck(mCheck);

          const needsInboxReview =
            single.confidence !== "high" ||
            (single.uncertain_fields?.length ?? 0) > 0 ||
            (mCheck.checked && !mCheck.valid) ||
            single.total_amount <= 0 ||
            !single.merchant_name.trim();

          const mergedTags = Array.from(
            new Set([
              ...ruled.tags,
              ...(needsInboxReview ? ["low-confidence"] : []),
              ...(single.uncertain_fields?.includes("type") ? ["type-uncertain"] : []),
              ...(mCheck.checked && !mCheck.valid ? ["math-mismatch"] : []),
            ])
          );

          const transfer = extractedType(single)==="transfer";
          const accountPatch=statementId||transfer ? applyStatementAccount({
            type:extractedType(single),merchant_name:single.merchant_name,currency:single.currency,
            total_amount:single.total_amount,transaction_date:single.date||getTodayISO(),
            statement_direction:single.statement_direction??"unknown",
          },statementId,history,accounts) : {account_id:ruled.account_id||"acc-octopus",to_account_id:null};
          const nextInitial: Partial<ExpenseFormValues> = {
            type: extractedType(single),
            category_id: extractedType(single)==="income" ? incomeCategoryId(single.income_category) : undefined,
            account_id: accountPatch.account_id,
            to_account_id: accountPatch.to_account_id,
            merchant_name: single.merchant_name,
            transaction_date: single.date || getTodayISO(),
            total_amount: single.total_amount,
            currency: single.currency || primaryCurrency,
            category: ruled.category,
            subcategory_id: ruled.subcategory_id,
            items: single.items,
            notes:
              mCheck.checked && !mCheck.valid
                ? lang === "en"
                  ? mCheck.messageEn
                  : mCheck.messageZh
                : "",
            tags: mergedTags,
            is_warranty: Boolean(single.is_warranty),
            warranty_months: single.warranty_months || 0,
          };

          setInitialValues(nextInitial);
          setUncertainFields(single.uncertain_fields ?? []);

          // Smart Routing (Option A): Low confidence or math mismatch -> auto-stash in /inbox Review Queue
          if (needsInboxReview && !transfer) {
            const baseAmt = convertAmount(
              single.total_amount,
              single.currency || primaryCurrency,
              primaryCurrency,
              rates
            );
            const draft = await localCreateExpense(
              {
                ledger_id: activeLedgerId,
                type: extractedType(single),
            category_id: extractedType(single)==="income" ? incomeCategoryId(single.income_category) : undefined,
                account_id: nextInitial.account_id || "acc-octopus",
                merchant_name: single.merchant_name || (lang === "en" ? "Unverified Receipt" : "待核对小票"),
                transaction_date: single.date || getTodayISO(),
                total_amount: single.total_amount,
                currency: single.currency || primaryCurrency,
                fx_rate:
                  single.total_amount > 0
                    ? Number((baseAmt / single.total_amount).toFixed(6))
                    : 1,
                base_amount: baseAmt,
                category: ruled.category,
                subcategory_id: ruled.subcategory_id,
                items: single.items,
                notes: nextInitial.notes || "",
                tags: mergedTags,
                is_warranty: Boolean(single.is_warranty),
                warranty_months: single.warranty_months || 0,
                status: "draft",
              },
              {
                imageBlob: img.blob,
                thumbnailBlob: img.thumbnailBlob,
                imageHash: hash,
                perceptualHash: dHash,
                userId,
                cloudSyncEnabled,
              }
            );
            setAutoDraftId(draft.id);
            setRoutedToInboxReason(
              mCheck.checked && !mCheck.valid
                ? lang === "en"
                  ? "Receipt math mismatch detected — saved as a draft in Review Inbox."
                  : "小票金额自校验发现差额，已自动放入「待确认箱」等你核对。"
                : lang === "en"
                  ? "Some fields had low confidence — saved as a draft in Review Inbox."
                  : "部分字段识别置信度较低，已自动放入「待确认箱」，确认后才会正式入账。"
            );
            setQuickConfirmMode(false);
            setShowFullForm(true);
          } else {
            setAutoDraftId(null);
            setRoutedToInboxReason(null);
            setQuickConfirmMode(extractedType(single)==="expense" && !needsInboxReview);
            setShowFullForm(extractedType(single)!=="expense");
          }
        }

        logOnboardEvent("first_scan_success", { count: list.length });
        setFormKey((k) => k + 1);
        setStage("review");
      }
    },
    [
      activeLedgerId,
      cloudSyncEnabled,
      lang,
      primaryCurrency,
      rates,
      userId,
    ]
  );

  const runExtraction = useCallback(
    async (
      img: CompressedImage,
      hash: string | null,
      dHash: string | null,
      bypassCache = false
    ) => {
      setStage("processing");
      setStatusText(t.scan.extracting);
      setExtractError(null);
      setCacheHit(false);

      // 1. Check local extraction_cache first (0ms & zero AI cost!)
      const cacheKey = hash ? `${hash}:${CLIENT_PROMPT_VERSION}` : null;
      if (cacheKey && !bypassCache) {
        const cached = await db.extraction_cache.get(cacheKey);
        if (cached) {
          try {
            const list = JSON.parse(cached.result_json) as ReceiptExtractionResult[];
            if (Array.isArray(list) && list.length > 0) {
              setCacheHit(true);
              await populateExtractedList(list, img, hash, dHash);
              return;
            }
          } catch {
            // ignore corrupted cache
          }
        }
      }

      // 2. Offline capture fallback
      if (!navigator.onLine) {
        await localCreateExpense(
          {
            ledger_id: activeLedgerId,
            type: "expense",
            account_id: "acc-octopus",
            merchant_name:
              lang === "en" ? "Pending Scan (Offline)" : "离线待识别小票",
            transaction_date: getTodayISO(),
            total_amount: 0,
            currency: primaryCurrency,
            category: "other",
            items: [],
            notes:
              lang === "en"
                ? "Captured offline — will scan automatically once back online."
                : "断网拍摄，联网后将自动识别。",
            tags: ["offline-pending"],
            status: "draft",
          },
          {
            imageBlob: img.blob,
            thumbnailBlob: img.thumbnailBlob,
            imageHash: hash,
            perceptualHash: dHash,
            userId,
            cloudSyncEnabled,
            pendingExtract: true,
          }
        );
        setSavedOfflinePending(true);
        setSavedCount(1);
        setStage("saved");
        return;
      }

      // 3. Call HMAC-authenticated /api/receipts/extract
      try {
        const res = await fetchAiEndpoint("/api/receipts/extract", {
          imageBase64: img.dataUrl,
          locale: lang,
        });

        const json = await res.json();
        if (!res.ok || !json.success) {
          if (res.status === 429) {
            throw new Error("RATE_LIMIT");
          }
          if (res.status === 504) throw new Error("TIMEOUT");
          if (res.status === 500 || res.status === 503) throw new Error("UNAVAILABLE");
          throw new Error("EXTRACT_FAILED");
        }

        const list: ReceiptExtractionResult[] = Array.isArray(
          json.data?.expenses
        )
          ? json.data.expenses
          : json.data
            ? [json.data]
            : [];

        if (cacheKey && list.length > 0) {
          await db.extraction_cache.put({
            key: cacheKey,
            prompt_version: json.promptVersion || CLIENT_PROMPT_VERSION,
            result_json: JSON.stringify(list),
            created_at: new Date().toISOString(),
          });
        }

        await populateExtractedList(list, img, hash, dHash);
      } catch (err) {
        logOnboardEvent("first_scan_fail");
        setBatchRows(null);
        setQuickConfirmMode(false);
        setShowFullForm(true);
        const code = err instanceof Error ? err.message : "";
        setExtractError(
          code === "RATE_LIMIT"
            ? lang === "en"
              ? "Daily or short-term scan limit reached (resets at midnight). You can fill in the form below right away."
              : "当前识别次数达到上限（次日 0 点恢复）。你可以直接填写下方表单保存。"
            : code === "UNAVAILABLE" || code === "TIMEOUT"
              ? lang === "en"
                ? "Automatic scanning is temporarily unavailable or timed out. Fill in the form manually and save before leaving."
                : "当前部署尚未开启识别服务，你可以直接手动填写下方金额与商家。"
              : lang === "en"
                ? "Could not read this photo clearly. Your photo remains in this form. Fill in the fields and save before leaving, or pick a clearer photo."
                : "这张图片暂未识别成功。照片仍在当前表单，请填写并在离开前保存，或更换清晰照片。"
        );
        setInitialValues({
          type: "expense",
          account_id: "acc-octopus",
          merchant_name: "",
          transaction_date: getTodayISO(),
          total_amount: 0,
          currency: primaryCurrency,
          category: "other",
          items: [],
          notes: "",
          tags: [],
        });
        setUncertainFields(["merchant_name", "total_amount", "date"]);
        setFormKey((k) => k + 1);
        setStage("review");
      }
    },
    [
      activeLedgerId,
      cloudSyncEnabled,
      lang,
      populateExtractedList,
      primaryCurrency,
      t.scan.extracting,
      userId,
    ]
  );

  const handleFile = useCallback(
    async (file: File) => {
      const pdf = isPdfFile(file);
      if (!file.type.startsWith("image/") && !pdf) return;
      setSaveError(null);
      setDuplicateWarning(null);
      setMathCheck(null);
      setPdfNotice(null);
      setSavedOfflinePending(false);
      setStage("processing");
      setStatusText(
        pdf
          ? lang === "en"
            ? "Rendering PDF pages..."
            : "正在渲染 PDF 页面..."
          : t.scan.compressing
      );

      try {
        let targetFile = file;
        if (pdf) {
          const rendered = await renderPdfToImageFile(file, { maxPages: 1 });
          targetFile = rendered.file;
          setPdfNotice(
            lang === "en"
              ? `Rendered PDF (${rendered.renderedPages}/${rendered.pageCount} page${rendered.pageCount > 1 ? "s" : ""})`
              : `已转换 PDF（第 1–${rendered.renderedPages} 页，共 ${rendered.pageCount} 页）`
          );
        }

        const result = await compressReceiptImage(targetFile, {
          maxWidth: 1024,
          maxHeight: 1600,
          quality: 0.76,
        });
        setCompressed(result);

        const [hash, dHash] = await Promise.all([
          computeBlobSha256(result.blob),
          computePerceptualDHash(result.blob),
        ]);
        setImageHash(hash);
        setPerceptualHash(dHash);

        const dup = await findDuplicateByImageHash(hash, dHash);
        if (dup.isDuplicate && dup.matchedExpense) {
          setDuplicateWarning(
            dup.reason === "perceptual_hash"
              ? lang === "en"
                ? `Visually identical receipt detected (dHash): ${dup.matchedExpense.merchant_name} (${dup.matchedExpense.transaction_date}).`
                : `检测到疑似重拍同一张小票（感知哈希匹配）：${dup.matchedExpense.merchant_name}（${dup.matchedExpense.transaction_date}）。`
              : lang === "en"
                ? `Exact same receipt image was already recorded (${dup.matchedExpense.merchant_name}, ${dup.matchedExpense.transaction_date}).`
                : `这张完全相同的图片已录入过（${dup.matchedExpense.merchant_name}，${dup.matchedExpense.transaction_date}），请注意防重！`
          );
        }

        await runExtraction(result, hash, dHash, false);
      } catch (err) {
        setExtractError(
          err instanceof Error ? err.message : t.scan.extractFailed
        );
        setStage("idle");
      }
    },
    [lang, runExtraction, t.scan.compressing, t.scan.extractFailed]
  );

  useEffect(() => {
    // Handle Quick Ingest deep links (/scan?ingest=1&merchant=...&amount=...)
    if ((searchParams.get("ingest") === "1" || searchParams.get("type")==="income") && !shareConsumedRef.current) {
      shareConsumedRef.current = true;
      const m = searchParams.get("merchant") || "";
      const a = Number(searchParams.get("amount") || 0);
      const c = (searchParams.get("currency") || primaryCurrency) as ExpenseFormValues["currency"];
      const d = searchParams.get("date") || getTodayISO();
      setInitialValues({
        type: searchParams.get("type")==="income" ? "income" : "expense",
        account_id: "acc-octopus",
        merchant_name: m,
        total_amount: a,
        currency: c,
        transaction_date: d,
        category: "other",
        items: [],
        notes: searchParams.get("source") ? `Imported via ${searchParams.get("source")}` : "",
        tags: [],
      });
      setFormKey((k) => k + 1);
      setStage("review");
      return;
    }

    if (searchParams.get("source") !== "share" || shareConsumedRef.current) {
      return;
    }
    shareConsumedRef.current = true;
    consumeSharedReceiptImage().then((file) => {
      if (file) {
        setSharedNotice(true);
        void handleFile(file);
      }
    });
  }, [searchParams, handleFile, primaryCurrency]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void handleFile(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  const handleManualEntry = (type: "expense" | "income" = "expense") => {
    setCompressed(null);
    setImageHash(null);
    setPerceptualHash(null);
    setDuplicateWarning(null);
    setMathCheck(null);
    setPdfNotice(null);
    setAutoDraftId(null);
    setRoutedToInboxReason(null);
    setQuickConfirmMode(false);
    setShowFullForm(false);
    setBatchRows(null);
    setExtractError(null);
    setSaveError(null);
    setUncertainFields([]);
    setInitialValues({
      type,
      category_id: type==="income" ? incomeCategoryId() : undefined,
      account_id: "acc-octopus",
      merchant_name: "",
      transaction_date: getTodayISO(),
      total_amount: 0,
      currency: primaryCurrency,
      category: "other",
      items: [],
      notes: "",
      tags: [],
    });
    setFormKey((k) => k + 1);
    setStage("review");
  };

  const handleSaveSingle = async (values: ExpenseFormValues) => {
    setSaving(true);
    setSaveError(null);

    try {
      const baseAmt = convertAmount(
        values.total_amount,
        values.currency,
        primaryCurrency,
        rates
      );
      const fxRate =
        values.total_amount > 0
          ? Number((baseAmt / values.total_amount).toFixed(6))
          : 1;

      if (autoDraftId) {
        await localUpdateExpense(
          autoDraftId,
          {
            ...values,
            fx_rate: fxRate,
            base_amount: baseAmt,
            tags: (values.tags ?? []).filter(
              (tg) => tg !== "low-confidence" && tg !== "math-mismatch"
            ),
            status: "confirmed",
          },
          cloudSyncEnabled
        );
      } else {
        await localCreateExpense(
          {
            ...values,
            ledger_id: activeLedgerId,
            fx_rate: fxRate,
            base_amount: baseAmt,
            status: "confirmed",
          },
          {
            imageBlob: compressed?.blob ?? null,
            thumbnailBlob: compressed?.thumbnailBlob ?? null,
            imageHash,
            perceptualHash,
            userId,
            cloudSyncEnabled,
          }
        );
      }
      if (cloudSyncEnabled && isOnline) void triggerSync();
      markTaskDone("first_receipt");
      void recheckStoragePersisted();
      const totalNow = await db.expenses
        .filter(
          (e) =>
            !e.is_deleted &&
            (e.ledger_id || "local-default") === activeLedgerId &&
            e.status === "confirmed"
        )
        .count();
      if (totalNow >= 3) markTaskDone("three_receipts");
      setSavedRealCount(totalNow);
      setLastSavedSummary({
        merchant: values.merchant_name,
        amount: values.total_amount,
        currency: values.currency,
      });
      setAutoDraftId(null);
      setSavedCount(1);
      setStage("saved");
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "Failed to save expense."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveBatch = async (rows: ExpenseFormValues[]) => {
    setSaving(true);
    setSaveError(null);

    try {
      const created = await localCreateBatchExpenses(
        rows.map((r) => {
          const baseAmt = convertAmount(
            r.total_amount,
            r.currency,
            primaryCurrency,
            rates
          );
          return {
            ...r,
            ledger_id: activeLedgerId,
            type: r.type || "expense",
            account_id: r.account_id || "acc-octopus",
            fx_rate:
              r.total_amount > 0
                ? Number((baseAmt / r.total_amount).toFixed(6))
                : 1,
            base_amount: baseAmt,
            status: "confirmed" as const,
          };
        }),
        {
          imageBlob: compressed?.blob ?? null,
          thumbnailBlob: compressed?.thumbnailBlob ?? null,
          imageHash,
          perceptualHash,
          userId,
          cloudSyncEnabled,
        }
      );
      if (cloudSyncEnabled && isOnline) void triggerSync();
      setSavedCount(created.length);
      setStage("saved");
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "Failed to save expenses."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setCompressed(null);
    setImageHash(null);
    setPerceptualHash(null);
    setDuplicateWarning(null);
    setMathCheck(null);
    setPdfNotice(null);
    setAutoDraftId(null);
    setRoutedToInboxReason(null);
    setQuickConfirmMode(false);
    setShowFullForm(false);
    setBatchRows(null);
    setExtractError(null);
    setSaveError(null);
    setUncertainFields([]);
    setSharedNotice(false);
    setCacheHit(false);
    setSavedOfflinePending(false);
    setStage("idle");
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t.scan.title}</h1>
        <p className="text-sm text-muted-foreground">{t.scan.subtitle}</p>
      </div>

      {stage === "idle" && (
        <CoachCard
          task="first_receipt"
          when={shouldShowFirstScanCoach(onboarding)}
          title={
            lang === "en"
              ? "Keep the receipt flat and well lit"
              : "把小票放平，光线亮一点"
          }
        >
          <p className="text-muted-foreground">
            {lang === "en"
              ? "Keep the total line in frame. Works with paper receipts, Octopus/Alipay screenshots, and PDF e-invoices."
              : "金额那一行尽量完整入镜。纸质小票、八达通/支付宝截图、PDF 电子发票都可以直接传。"}
          </p>
          <p className="mt-2 font-mono text-[11px] text-foreground/80">
            {lang === "en"
              ? "① Snap or pick  ─  ② Auto-read  ─  ③ 1-tap save"
              : "① 对准拍照 / 选文件  ─  ② 自动识别  ─  ③ 一键确认保存"}
          </p>
        </CoachCard>
      )}

      {stage === "idle" && <QuickVoiceLog />}

      {!isOnline && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span>
            {lang === "en"
              ? "Offline mode: photos are saved locally and scanned once back online."
              : "当前离线：拍摄的小票将先存入本地队列，联网后自动识别。"}
          </span>
        </div>
      )}

      {sharedNotice && stage !== "saved" && (
        <div className="rounded-md border border-border bg-secondary px-3 py-2 text-xs font-medium">
          {t.scan.sharedLoaded}
        </div>
      )}

      {stage === "idle" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            {/* Native direct-tap file inputs overlaid on full buttons — 100% reliable on Android WebAPK / PWA */}
            <label className="relative flex h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium shadow-xs transition-opacity active:opacity-90 overflow-hidden">
              <Camera className="h-6 w-6 pointer-events-none" />
              <span className="pointer-events-none">{t.scan.takePhoto}</span>
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleInputChange}
                className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
              />
            </label>

            <label className="relative flex h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-border bg-background text-foreground text-sm font-medium shadow-xs transition-colors hover:bg-secondary/60 active:bg-secondary overflow-hidden">
              <ImagePlus className="h-6 w-6 pointer-events-none" />
              <span className="pointer-events-none">{t.scan.chooseAlbum}</span>
              <input
                ref={albumInputRef}
                type="file"
                accept="image/*,application/pdf"
                onChange={handleInputChange}
                className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
              />
            </label>
          </div>

          <label
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`relative block cursor-pointer rounded-xl border border-dashed p-7 text-center text-xs text-muted-foreground transition-colors overflow-hidden ${
              isDragging
                ? "border-foreground bg-secondary text-foreground"
                : "border-border hover:border-foreground/40"
            }`}
          >
            <span className="pointer-events-none">{t.scan.dropHint}</span>
            <input
              type="file"
              accept="image/*,application/pdf"
              onChange={handleInputChange}
              className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
            />
          </label>

          <Button
            type="button"
            variant="ghost"
            onClick={() => handleManualEntry(searchParams.get("type")==="income" ? "income" : "expense")}
            className="w-full gap-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <PenLine className="h-3.5 w-3.5" />
            {t.scan.manualEntry}
          </Button>
          <Button type="button" variant="outline" onClick={()=>handleManualEntry("income")} className="w-full gap-2 text-xs">{lang==="en"?"Record income":"记收入"}</Button>
        </div>
      )}

      {stage === "processing" && (
        <Card className="border-border shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-12">
            {compressed && (
              <LocalReceiptImage
                src={compressed.dataUrl}
                alt="Receipt preview"
                className="max-h-48 rounded-lg border border-border object-contain opacity-60"
              />
            )}
            <div className="flex items-center gap-2 text-sm font-medium">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{statusText}</span>
            </div>
            <div className="flex flex-wrap justify-center gap-3 text-[11px] text-muted-foreground">
              <span>{lang === "en" ? "✓ Finding merchant" : "✓ 识别商家"}</span>
              <span>{lang === "en" ? "✓ Reading total" : "✓ 提取金额与日期"}</span>
              <span>{lang === "en" ? "… Auditing math" : "… 核对小票小计"}</span>
            </div>
          </CardContent>
        </Card>
      )}

      {stage === "review" && (
        <div className="space-y-4">
          {cacheHit && (
            <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <Zap className="h-3.5 w-3.5" />
              {lang === "en"
                ? "Loaded previous scan result from local cache."
                : "已从本地缓存读取上次识别结果。"}
            </div>
          )}

          {duplicateWarning && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <span>{duplicateWarning}</span>
            </div>
          )}

          {pdfNotice && (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-secondary px-3 py-2 text-xs text-muted-foreground">
              <span>{pdfNotice}</span>
            </div>
          )}

          {mathCheck && mathCheck.checked && !mathCheck.valid && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <span>{lang === "en" ? mathCheck.messageEn : mathCheck.messageZh}</span>
            </div>
          )}

          {compressed && (
            <Card className="border-border shadow-none">
              <CardContent className="flex flex-col sm:flex-row items-center gap-4 py-4">
                <LocalReceiptImage
                  src={compressed.dataUrl}
                  alt="Receipt"
                  className="h-36 w-28 rounded-md border border-border object-cover bg-secondary shrink-0"
                />
                <div className="flex-1 space-y-2 text-center sm:text-left">
                  <p className="text-xs text-muted-foreground font-mono">
                    {compressed.width}×{compressed.height} ·{" "}
                    {(compressed.sizeBytes / 1024).toFixed(0)} KB ·{" "}
                    {compressed.mimeType.replace("image/", "").toUpperCase()}
                  </p>
                  <div className="flex flex-wrap justify-center sm:justify-start gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleReset}
                      className="h-8 gap-1.5 text-xs"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t.scan.retake}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void runExtraction(compressed, imageHash, perceptualHash, true)
                      }
                      className="h-8 gap-1.5 text-xs"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t.scan.reExtract}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {routedToInboxReason && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-amber-400 bg-amber-50 p-3.5 text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <Inbox className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                <span>{routedToInboxReason}</span>
              </div>
              <Button
                asChild
                size="sm"
                variant="outline"
                className="h-7 shrink-0 border-amber-400 bg-white text-xs text-amber-950"
              >
                <Link href="/inbox">
                  {lang === "en" ? "Open Review Inbox →" : "去待确认箱处理 →"}
                </Link>
              </Button>
            </div>
          )}

          {extractError && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {extractError.startsWith("Multi-page PDF:") ? <><p>{lang==="en"?"Use Statement Import to process every page of a multi-page statement. For receipts, split the PDF into individual receipts.":"多页流水账单请前往月结对账，以逐页处理。多页小票请按独立小票拆分。"}</p><Link href="/reconcile" className="underline">{lang==="en"?"Open Statement Import":"前往账单导入"}</Link></> : extractError}
            </div>
          )}

          {saveError && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              {t.common.errorPrefix}
              {saveError}
            </div>
          )}

          <Card className="border-border shadow-none">
            <CardContent className="pt-6">
              {batchRows ? (
                <BatchExpenseEditor
                  key={formKey}
                  initialRows={batchRows}
                  isSubmitting={saving}
                  onSubmit={handleSaveBatch}
                  onCancel={handleReset}
                />
              ) : quickConfirmMode && !showFullForm && initialValues.merchant_name ? (
                <div className="space-y-4">
                  <div className="flex items-baseline justify-between gap-3 rounded-xl bg-secondary/40 px-4 py-4">
                    <div className="min-w-0">
                      <p className="text-lg font-semibold truncate">
                        {initialValues.merchant_name}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {t.categories[initialValues.category || "other"]} ·{" "}
                        {initialValues.transaction_date}
                      </p>
                    </div>
                    <p className="text-2xl font-semibold font-mono shrink-0">
                      {formatMoney(
                        initialValues.total_amount || 0,
                        initialValues.currency || primaryCurrency
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void handleSaveSingle({
                          type: initialValues.type || "expense",
                          account_id: initialValues.account_id || "acc-octopus",
                          merchant_name: initialValues.merchant_name || "",
                          transaction_date:
                            initialValues.transaction_date || getTodayISO(),
                          total_amount: initialValues.total_amount || 0,
                          currency: initialValues.currency || primaryCurrency,
                          category: initialValues.category || "other",
                          subcategory_id: initialValues.subcategory_id ?? null,
                          items: initialValues.items ?? [],
                          notes: initialValues.notes ?? "",
                          tags: initialValues.tags ?? [],
                          is_warranty: Boolean(initialValues.is_warranty),
                          warranty_months: initialValues.warranty_months ?? 0,
                        })
                      }
                      className="flex-1 h-11 text-sm font-medium"
                    >
                      {saving
                        ? t.scan.saving
                        : lang === "en"
                          ? "Save it"
                          : "就这样，记下来"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleReset}
                      disabled={saving}
                      className="h-11"
                    >
                      {t.scan.retake}
                    </Button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowFullForm(true)}
                    className="flex w-full items-center justify-center gap-1 py-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <span>
                      {lang === "en"
                        ? "More details (category, currency, notes, items)"
                        : "其他信息（分类 / 币种 / 备注 / 明细）"}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {quickConfirmMode && (
                    <button
                      type="button"
                      onClick={() => setShowFullForm(false)}
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                      {lang === "en" ? "Back to 1-tap summary" : "收起回极简确认卡"}
                    </button>
                  )}
                  <ExpenseForm
                    key={formKey}
                    initialValues={initialValues}
                    uncertainFields={uncertainFields}
                    compactDefault={true}
                    submitLabel={saving ? t.scan.saving : t.scan.saveBtn}
                    isSubmitting={saving}
                    onSubmit={handleSaveSingle}
                    extraActions={
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleReset}
                        disabled={saving}
                        className="h-10"
                      >
                        {t.scan.retake}
                      </Button>
                    }
                  />
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {stage === "saved" && (
        <Card className="border-border shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-10 text-center">
            <CheckCircle2 className="h-10 w-10 text-emerald-600" />
            <div className="space-y-1">
              <p className="text-lg font-semibold">
                {savedOfflinePending
                  ? lang === "en"
                    ? "Saved offline — will auto-scan when online!"
                    : "已暂存到本地离线队列，联网后将自动识别！"
                  : savedCount > 1
                    ? t.scan.savedBatchSuccess.replace(
                        "{count}",
                        String(savedCount)
                      )
                    : lang === "en"
                      ? "Saved"
                      : "已记录"}
              </p>
              {lastSavedSummary && savedCount === 1 && !savedOfflinePending && (
                <p className="text-sm text-muted-foreground font-mono">
                  {lastSavedSummary.merchant} ·{" "}
                  {formatMoney(lastSavedSummary.amount, lastSavedSummary.currency)}
                </p>
              )}
            </div>

            {/* L1 Step 4 Aha Next-Steps Card */}
            {!savedOfflinePending && (
              <div className="w-full max-w-sm divide-y divide-border rounded-xl border border-border bg-secondary/25 text-left text-xs overflow-hidden">
                {savedRealCount < 3 && (
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <span>
                      {lang === "en"
                        ? `${3 - savedRealCount} more to unlock your weekly summary`
                        : `再记 ${3 - savedRealCount} 笔，解锁「本周小结」`}
                    </span>
                    <span className="font-mono tracking-widest">
                      {"●".repeat(Math.min(3, savedRealCount))}
                      {"○".repeat(Math.max(0, 3 - savedRealCount))}
                    </span>
                  </div>
                )}
                <Link
                  href="/settings"
                  className="flex items-center justify-between px-3.5 py-2.5 hover:bg-secondary/60 transition-colors"
                >
                  <span>
                    {lang === "en"
                      ? "Set a monthly budget (30s)"
                      : "设一个本月预算（30 秒）"}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                </Link>
                <Link
                  href="/reconcile"
                  className="flex items-center justify-between px-3.5 py-2.5 hover:bg-secondary/60 transition-colors"
                >
                  <span>
                    {lang === "en"
                      ? "See how month-end checking works"
                      : "月底怎么核对账单？先看一眼"}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                </Link>
              </div>
            )}

            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <Button onClick={handleReset}>{t.scan.scanAnother}</Button>
              <Button variant="outline" asChild>
                <Link href="/dashboard">
                  {lang === "en" ? "View Ledger" : "看看账本"}
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export default function ScanPage() {
  return (
    <Suspense
      fallback={
        <div className="py-12 text-center text-sm text-muted-foreground" />
      }
    >
      <ScanPageContent />
    </Suspense>
  );
}
