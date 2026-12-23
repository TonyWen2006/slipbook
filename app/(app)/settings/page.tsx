"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Cloud,
  HardDrive,
  RefreshCw,
  Download,
  Upload,
  Trash2,
  LogIn,
  LogOut,
  CheckCircle2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  db,
  localClearAllData,
  localSaveBudget,
} from "@/lib/db/dexie";
import {
  exportExpensesCsv,
  exportExpensesJson,
} from "@/lib/export-utils";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  CURRENCIES,
  EXPENSE_CATEGORIES,
  type Currency,
  type Expense,
  type ExpenseCategory,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

export default function SettingsPage() {
  const { t, lang } = useI18n();
  const {
    storagePersisted,
    userEmail,
    cloudSyncEnabled,
    setCloudSyncEnabled,
    primaryCurrency,
    setPrimaryCurrency,
    rates,
    ratesDate,
    syncing,
    lastSyncedAt,
    triggerSync,
    refreshRates,
  } = useLocalApp();

  const expenses =
    useLiveQuery(
      () => db.expenses.filter((e) => !e.is_deleted).toArray(),
      []
    ) ?? [];
  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? [];

  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [budgetInputs, setBudgetInputs] = useState<Record<string, string>>({});
  const [budgetSaved, setBudgetSaved] = useState(false);

  const getBudgetValue = (key: string) => {
    if (key in budgetInputs) return budgetInputs[key];
    const found = budgets.find((b) => b.category === key);
    return found ? String(found.monthly_limit) : "";
  };

  const handleSaveBudgets = async () => {
    const keys: Array<"total" | ExpenseCategory> = [
      "total",
      ...EXPENSE_CATEGORIES,
    ];
    for (const k of keys) {
      if (k in budgetInputs) {
        const val = Number(budgetInputs[k]) || 0;
        await localSaveBudget(k, val, primaryCurrency);
      }
    }
    setBudgetSaved(true);
    setTimeout(() => setBudgetSaved(false), 2000);
  };

  const handleManualSync = async () => {
    setSyncMessage(null);
    const res = await triggerSync();
    if (res.error) {
      setSyncMessage(`Error: ${res.error}`);
    } else {
      setSyncMessage(
        lang === "en"
          ? `Synced: ↑${res.pushed} pushed, ↓${res.pulled} pulled`
          : `同步完成：上传 ${res.pushed} 条，拉取 ${res.pulled} 条`
      );
    }
  };

  const handleSignOut = async () => {
    const wipeLocal = window.confirm(
      lang === "en"
        ? "Also clear local IndexedDB data on this device for privacy? (Cancel to keep local copy)"
        : "退出登录时是否同时清空本机 IndexedDB 缓存数据？（点取消则保留本地副本）"
    );
    if (isSupabaseConfigured()) {
      const supabase = createClient();
      await supabase.auth.signOut();
    }
    setCloudSyncEnabled(false);
    if (wipeLocal) {
      await localClearAllData();
    }
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Expense[];
      if (!Array.isArray(parsed)) throw new Error("Invalid backup file");
      await db.expenses.bulkPut(
        parsed.map((item) => ({
          ...item,
          id: item.id || crypto.randomUUID(),
          sync_status: cloudSyncEnabled ? "pending" : "local_only",
          is_deleted: false,
        }))
      );
      alert(
        lang === "en"
          ? `Imported ${parsed.length} expenses.`
          : `成功导入 ${parsed.length} 条账单！`
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : "Import failed");
    }
  };

  const handleClearLocal = async () => {
    if (
      !window.confirm(
        lang === "en"
          ? "Permanently delete ALL local expenses, images, and budgets on this device?"
          : "确定要清空本机所有本地账单、小票缓存和预算设置吗？"
      )
    ) {
      return;
    }
    await localClearAllData();
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {lang === "en" ? "Settings & Data" : "设置与数据管理"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {lang === "en"
            ? "Local-first privacy controls, cloud sync, primary currency, and budgets."
            : "本地存储隐私模式、可选云同步、主币种汇率与月度预算配置。"}
        </p>
      </div>

      {/* 1. Storage & Optional Cloud Sync */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            {cloudSyncEnabled && userEmail ? (
              <Cloud className="h-4 w-4 text-emerald-600" />
            ) : (
              <HardDrive className="h-4 w-4" />
            )}
            {lang === "en" ? "Storage & Cloud Sync" : "本地存储与云端同步"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? `Local IndexedDB (${expenses.length} records) · Persistence: ${storagePersisted ? "Granted" : "Standard"}`
              : `本机 IndexedDB（当前 ${expenses.length} 笔账单）· 持久化保护：${storagePersisted ? "已开启" : "默认"}`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {userEmail ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2.5 text-xs">
                <div>
                  <p className="font-medium">{userEmail}</p>
                  <p className="text-muted-foreground">
                    {lastSyncedAt
                      ? `${lang === "en" ? "Last synced" : "上次同步"}: ${new Date(lastSyncedAt).toLocaleString()}`
                      : lang === "en"
                        ? "Not synced yet"
                        : "尚未同步"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant={cloudSyncEnabled ? "default" : "outline"}
                    onClick={() => setCloudSyncEnabled(!cloudSyncEnabled)}
                    className="h-8 text-xs"
                  >
                    {cloudSyncEnabled
                      ? lang === "en"
                        ? "Cloud Sync: ON"
                        : "云同步：已开"
                      : lang === "en"
                        ? "Local-Only Mode"
                        : "纯本地模式"}
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleManualSync()}
                  disabled={syncing || !cloudSyncEnabled}
                  className="gap-1.5 text-xs"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`}
                  />
                  {lang === "en" ? "Sync Now" : "立即同步"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleSignOut()}
                  className="gap-1.5 text-xs text-muted-foreground"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {lang === "en" ? "Sign Out" : "退出账号"}
                </Button>
              </div>
              {syncMessage && (
                <p className="text-xs text-muted-foreground">{syncMessage}</p>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/40 p-3 text-xs">
              <div className="space-y-0.5">
                <p className="font-medium">
                  {lang === "en"
                    ? "Running in Pure Local-Only Mode"
                    : "当前为纯本地隐私模式（免登录）"}
                </p>
                <p className="text-muted-foreground">
                  {lang === "en"
                    ? "All expenses stay 100% on your device. Sign in anytime to enable multi-device cloud sync."
                    : "所有账单与图片 100% 仅存在你的设备中；如需多设备同步，可随时自愿登录。"}
                </p>
              </div>
              <Button asChild size="sm" className="gap-1.5 text-xs">
                <Link href="/login">
                  <LogIn className="h-3.5 w-3.5" />
                  {lang === "en" ? "Sign In for Sync" : "登录开启云同步"}
                </Link>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 2. Primary Currency & FX Rates */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base">
            {lang === "en"
              ? "Primary Currency & Exchange Rates"
              : "主币种与多币种自动换算"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? `Rates date: ${ratesDate} (Frankfurter API daily cache)`
              : `汇率基准日期：${ratesDate}（每日自动缓存，支持离线折算）`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3">
            <Select
              value={primaryCurrency}
              onValueChange={(v) => setPrimaryCurrency(v as Currency)}
            >
              <SelectTrigger className="w-36">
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

            <Button
              size="sm"
              variant="outline"
              onClick={() => void refreshRates()}
              className="gap-1.5 text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {lang === "en" ? "Refresh Rates" : "刷新汇率"}
            </Button>
          </div>

          <p className="font-mono text-[11px] text-muted-foreground">
            1 USD ≈ {rates.HKD?.toFixed(2)} HKD · {rates.CNY?.toFixed(2)} CNY ·{" "}
            {rates.JPY?.toFixed(0)} JPY · {rates.EUR?.toFixed(2)} EUR
          </p>
        </CardContent>
      </Card>

      {/* 3. Monthly & Category Budgets */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base">
            {lang === "en" ? "Monthly Budgets" : "月度与分类预算"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? `Amounts in ${primaryCurrency}. Leave blank or 0 to disable a budget bar.`
              : `单位为 ${primaryCurrency}，留空或填 0 表示不设限。设置后将在看板顶部显示消耗进度条。`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1 sm:col-span-2">
              <Label className="text-xs">
                {lang === "en" ? "Total Monthly Budget" : "月度总预算"}
              </Label>
              <Input
                type="number"
                min="0"
                step="100"
                value={getBudgetValue("total")}
                onChange={(e) =>
                  setBudgetInputs((prev) => ({
                    ...prev,
                    total: e.target.value,
                  }))
                }
                placeholder="e.g. 8000"
                className="font-mono"
              />
            </div>

            {EXPENSE_CATEGORIES.map((cat) => (
              <div key={cat} className="space-y-1">
                <Label className="text-xs">{t.categories[cat]}</Label>
                <Input
                  type="number"
                  min="0"
                  step="50"
                  value={getBudgetValue(cat)}
                  onChange={(e) =>
                    setBudgetInputs((prev) => ({
                      ...prev,
                      [cat]: e.target.value,
                    }))
                  }
                  placeholder="0"
                  className="h-8 font-mono text-xs"
                />
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" onClick={() => void handleSaveBudgets()}>
              {lang === "en" ? "Save Budgets" : "保存预算"}
            </Button>
            {budgetSaved && (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {lang === "en" ? "Saved" : "已保存"}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 4. Data Export / Import / Wipe */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base">
            {lang === "en" ? "Backup & Export" : "数据备份与导出"}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => exportExpensesJson(expenses)}
            disabled={expenses.length === 0}
            className="gap-1.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            {lang === "en" ? "Export JSON" : "导出 JSON 备份"}
          </Button>

          <Button
            size="sm"
            variant="outline"
            onClick={() => exportExpensesCsv(expenses)}
            disabled={expenses.length === 0}
            className="gap-1.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            {lang === "en" ? "Export CSV" : "导出 CSV"}
          </Button>

          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium hover:bg-secondary">
            <Upload className="h-3.5 w-3.5" />
            {lang === "en" ? "Import JSON" : "导入 JSON"}
            <input
              type="file"
              accept="application/json"
              onChange={handleImportJson}
              className="hidden"
            />
          </label>

          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleClearLocal()}
            className="gap-1.5 text-xs text-destructive hover:text-destructive border-destructive/30 ml-auto"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {lang === "en" ? "Clear Local Data" : "清空本机数据"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
