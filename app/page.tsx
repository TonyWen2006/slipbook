"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Camera, FileSpreadsheet, Eye, ArrowRight, ShieldCheck } from "lucide-react";
import { SlipbookLogo } from "@/components/brand/SlipbookLogo";
import { db } from "@/lib/db/dexie";
import {
  loadOnboardingState,
  logOnboardEvent,
  markTaskDone,
  shouldShowWelcome,
} from "@/lib/onboarding";
import { REAL_LEDGER_ID, seedSampleExpenses } from "@/lib/sample-data";
import { useI18n } from "@/lib/i18n";

export default function WelcomePage() {
  const router = useRouter();
  const { lang, toggleLang } = useI18n();
  const [checking, setChecking] = useState(true);
  const [seeding, setSeeding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const state = loadOnboardingState();
      const realCount = await db.expenses
        .filter(
          (e) =>
            !e.is_deleted && (e.ledger_id || REAL_LEDGER_ID) === REAL_LEDGER_ID
        )
        .count();

      if (cancelled) return;
      if (!shouldShowWelcome(state, { realExpenseCount: realCount })) {
        router.replace("/dashboard");
        return;
      }
      logOnboardEvent("welcome_view");
      setChecking(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const handlePickScan = () => {
    logOnboardEvent("path_pick", { path: "scan" });
    router.push("/scan");
  };

  const handlePickImport = () => {
    logOnboardEvent("path_pick", { path: "import" });
    router.push("/reconcile");
  };

  const handlePickSandbox = async () => {
    setSeeding(true);
    logOnboardEvent("path_pick", { path: "sandbox" });
    try {
      await seedSampleExpenses();
      router.push("/dashboard");
    } finally {
      setSeeding(false);
    }
  };

  const handleSkipToDashboard = () => {
    markTaskDone("first_receipt");
    router.push("/dashboard");
  };

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <SlipbookLogo size="lg" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="mx-auto flex w-full max-w-2xl items-center justify-between px-5 py-5">
        <div className="flex items-center gap-2.5">
          <SlipbookLogo size="md" />
          <span className="text-base font-semibold tracking-tight">Slipbook</span>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/help"
            className="text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            {lang === "en" ? "Guide" : "新手指南"}
          </Link>
          <button
            type="button"
            onClick={toggleLang}
            className="rounded-lg px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          >
            {lang === "zh" ? "EN" : "中文"}
          </button>
        </div>
      </header>

      <main className="mx-auto flex flex-1 w-full max-w-lg flex-col justify-center px-5 pb-14">
        <div className="space-y-8">
          {/* Headline */}
          <div className="space-y-3 text-center">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight leading-snug">
              {lang === "en"
                ? "Snap it now, know what's missing at month-end."
                : "拍一张小票，月底知道哪几笔没留票。"}
            </h1>
            <p className="text-sm text-muted-foreground">
              {lang === "en"
                ? "No sign-up required · Everything stays on your device."
                : "不用注册 · 数据只存在你的设备里"}
            </p>
          </div>

          {/* 3-Path Interactive Chooser */}
          <div className="divide-y divide-border rounded-2xl border border-border bg-card overflow-hidden shadow-xs">
            <button
              type="button"
              onClick={handlePickScan}
              className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-secondary/60"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-foreground text-background">
                  <Camera className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {lang === "en"
                      ? "I've got a receipt — snap it"
                      : "我手上就有小票，先拍一张"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {lang === "en"
                      ? "60-second guided first entry · supports photos & PDF"
                      : "60 秒完成第一笔记账 · 支持拍照、截图或电子发票 PDF"}
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
            </button>

            <button
              type="button"
              onClick={handlePickImport}
              className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-secondary/60"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
                  <FileSpreadsheet className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {lang === "en"
                      ? "I have a statement to import"
                      : "我有支付宝 / 微信 / 银行账单要整理"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {lang === "en"
                      ? "Import CSV or bank PDF eStatement to spot missing receipts"
                      : "导入 CSV 或香港银行 PDF 月结单，自动核对缺票与差额"}
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
            </button>

            <button
              type="button"
              disabled={seeding}
              onClick={() => void handlePickSandbox()}
              className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-secondary/60 disabled:opacity-60"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
                  <Eye className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {seeding
                      ? lang === "en"
                        ? "Opening sandbox..."
                        : "正在进入沙盒..."
                      : lang === "en"
                        ? "Just show me around"
                        : "先看看它长什么样"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {lang === "en"
                      ? "Isolated sandbox with 8 sample records — never touches your real ledger"
                      : "独立沙盒体验 8 笔示例账单，绝不污染真实账本，随时一键清空"}
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
            </button>
          </div>

          {/* Skip + Privacy Assurance */}
          <div className="space-y-3 text-center">
            <button
              type="button"
              onClick={handleSkipToDashboard}
              className="text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              {lang === "en"
                ? "Already have data? Go straight to Dashboard →"
                : "已经有数据？直接进看板 →"}
            </button>

            <p className="inline-flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>
                {lang === "en"
                  ? "Privacy: Nothing leaves your device unless you turn on cloud sync."
                  : "关于隐私：数据不会上传，除非你自己开启云同步。"}
              </span>
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
