"use client";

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
} from "lucide-react";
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
const CLIENT_PROMPT_VERSION = "v2.2";

function ScanPageContent() {
  const { t, lang } = useI18n();
  const {
    isOnline,
    userId,
    cloudSyncEnabled,
    primaryCurrency,
    rates,
    triggerSync,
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
    async (list: ReceiptExtractionResult[]) => {
      const rules = await db.rules.toArray();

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
            return {
              _key: crypto.randomUUID(),
              selected: true,
              merchant_name: item.merchant_name,
              transaction_date: item.date || getTodayISO(),
              total_amount: item.total_amount,
              currency: item.currency,
              category: ruled.category,
              subcategory_id: ruled.subcategory_id,
              account_id: ruled.account_id || "acc-octopus",
              items: item.items,
              notes: "",
              tags: ruled.tags,
              is_warranty: Boolean(item.is_warranty),
              warranty_months: item.warranty_months || 0,
              uncertainFields: item.uncertain_fields ?? [],
            };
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

          setInitialValues({
            type: single.is_refund ? "refund" : "expense",
            account_id: ruled.account_id || "acc-octopus",
            merchant_name: single.merchant_name,
            transaction_date: single.date || getTodayISO(),
            total_amount: single.total_amount,
            currency: single.currency || primaryCurrency,
            category: ruled.category,
            subcategory_id: ruled.subcategory_id,
            items: single.items,
            notes: "",
            tags: ruled.tags,
            is_warranty: Boolean(single.is_warranty),
            warranty_months: single.warranty_months || 0,
          });
          setUncertainFields(single.uncertain_fields ?? []);
        }

        setFormKey((k) => k + 1);
        setStage("review");
      }
    },
    [lang, primaryCurrency]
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
              await populateExtractedList(list);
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

        await populateExtractedList(list);
      } catch (err) {
        setBatchRows(null);
        const code = err instanceof Error ? err.message : "";
        setExtractError(
          code === "RATE_LIMIT"
            ? lang === "en"
              ? "Too many scans right now — please wait a moment or fill in the form below."
              : "当前识别次数较多，请稍候片刻再试，也可以直接填写下方表单保存。"
            : lang === "en"
              ? "Could not read this photo clearly. You can type the amount below or choose another photo."
              : "这张图片暂未识别成功，你可以直接填写下方金额和商家，或换一张更清晰的照片。"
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
      cloudSyncEnabled,
      lang,
      populateExtractedList,
      primaryCurrency,
      t.scan.extractFailed,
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
          const rendered = await renderPdfToImageFile(file, { maxPages: 2 });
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
    if (searchParams.get("ingest") === "1" && !shareConsumedRef.current) {
      shareConsumedRef.current = true;
      const m = searchParams.get("merchant") || "";
      const a = Number(searchParams.get("amount") || 0);
      const c = (searchParams.get("currency") || primaryCurrency) as ExpenseFormValues["currency"];
      const d = searchParams.get("date") || getTodayISO();
      setInitialValues({
        type: "expense",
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

  const handleManualEntry = () => {
    setCompressed(null);
    setImageHash(null);
    setPerceptualHash(null);
    setDuplicateWarning(null);
    setMathCheck(null);
    setPdfNotice(null);
    setBatchRows(null);
    setExtractError(null);
    setSaveError(null);
    setUncertainFields([]);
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

      await localCreateExpense(
        {
          ...values,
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
      if (cloudSyncEnabled && isOnline) void triggerSync();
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

      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleInputChange}
        className="hidden"
      />
      <input
        ref={albumInputRef}
        type="file"
        accept="image/*,application/pdf,.pdf"
        onChange={handleInputChange}
        className="hidden"
      />

      {stage === "idle" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="h-28 flex-col gap-2 rounded-xl text-sm font-medium"
            >
              <Camera className="h-6 w-6" />
              {t.scan.takePhoto}
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => albumInputRef.current?.click()}
              className="h-28 flex-col gap-2 rounded-xl border-border text-sm font-medium"
            >
              <ImagePlus className="h-6 w-6" />
              {t.scan.chooseAlbum}
            </Button>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => albumInputRef.current?.click()}
            className={`cursor-pointer rounded-xl border border-dashed p-7 text-center text-xs text-muted-foreground transition-colors ${
              isDragging
                ? "border-foreground bg-secondary text-foreground"
                : "border-border hover:border-foreground/40"
            }`}
          >
            {t.scan.dropHint}
          </div>

          <Button
            type="button"
            variant="ghost"
            onClick={handleManualEntry}
            className="w-full gap-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <PenLine className="h-3.5 w-3.5" />
            {t.scan.manualEntry}
          </Button>
        </div>
      )}

      {stage === "processing" && (
        <Card className="border-border shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-12">
            {compressed && (
              <img
                src={compressed.dataUrl}
                alt="Receipt preview"
                className="max-h-48 rounded-lg border border-border object-contain opacity-60"
              />
            )}
            <div className="flex items-center gap-2 text-sm font-medium">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{statusText}</span>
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
                <img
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

          {extractError && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {extractError}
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
              ) : (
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
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {stage === "saved" && (
        <Card className="border-border shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-12 text-center">
            <CheckCircle2 className="h-10 w-10 text-emerald-600" />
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
                  : t.scan.savedSuccess}
            </p>
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              <Button onClick={handleReset}>{t.scan.scanAnother}</Button>
              <Button variant="outline" asChild>
                <Link href="/expenses">{t.scan.viewExpenses}</Link>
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
