"use client";

import React, { useEffect, useMemo, useState } from "react";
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
  Plus,
  Wallet,
  Wand2,
  FolderTree,
  ChevronDown,
  ChevronUp,
  Smartphone,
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
  cleanupOrphanImages,
  db,
  getStorageEstimate,
  localClearAllData,
  localSaveBudget,
} from "@/lib/db/dexie";
import { exportExpensesCsv, exportExpensesJson } from "@/lib/export-utils";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  CATEGORY_COLORS,
  CURRENCIES,
  EXPENSE_CATEGORIES,
  formatMoney,
  type AccountType,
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
  const accounts =
    useLiveQuery(() => db.accounts.filter((a) => !a.archived).toArray(), []) ??
    [];
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? [];
  const rules =
    useLiveQuery(() => db.rules.orderBy("priority").toArray(), []) ?? [];

  const [storageEst, setStorageEst] = useState<{
    usageMB: number;
    quotaMB: number;
  } | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Account form state
  const [newAccName, setNewAccName] = useState("");
  const [newAccType, setNewAccType] = useState<AccountType>("bank");
  const [newAccCurr, setNewAccCurr] = useState<Currency>("HKD");

  // Subcategory form state
  const [subParent, setSubParent] = useState<ExpenseCategory>("food");
  const [subName, setSubName] = useState("");

  // Rule form state
  const [ruleMerchant, setRuleMerchant] = useState("");
  const [ruleCategory, setRuleCategory] = useState<ExpenseCategory>("food");

  // Budget form state
  const [budgetInputs, setBudgetInputs] = useState<Record<string, string>>({});
  const [rolloverEnabled, setRolloverEnabled] = useState(false);
  const [budgetSaved, setBudgetSaved] = useState(false);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);

  useEffect(() => {
    getStorageEstimate().then(setStorageEst);
  }, [expenses.length]);

  useEffect(() => {
    const totalB = budgets.find((b) => b.category === "total");
    if (totalB?.rollover !== undefined) {
      setRolloverEnabled(Boolean(totalB.rollover));
    }
  }, [budgets]);

  // Compute live balance per account
  const accountBalances = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of accounts) {
      map.set(acc.id, acc.opening_balance || 0);
    }
    for (const e of expenses) {
      const txType = e.type ?? "expense";
      const accId = e.account_id || "acc-octopus";
      if (txType === "expense") {
        map.set(accId, (map.get(accId) ?? 0) - e.total_amount);
      } else if (txType === "income" || txType === "refund") {
        map.set(accId, (map.get(accId) ?? 0) + e.total_amount);
      } else if (txType === "transfer") {
        map.set(accId, (map.get(accId) ?? 0) - e.total_amount);
        if (e.to_account_id) {
          map.set(
            e.to_account_id,
            (map.get(e.to_account_id) ?? 0) + e.total_amount
          );
        }
      }
    }
    return map;
  }, [accounts, expenses]);

  const handleAddAccount = async () => {
    if (!newAccName.trim()) return;
    await db.accounts.put({
      id: `acc-${crypto.randomUUID().slice(0, 8)}`,
      ledger_id: "local-default",
      name: newAccName.trim(),
      type: newAccType,
      currency: newAccCurr,
      opening_balance: 0,
      archived: false,
      created_at: new Date().toISOString(),
    });
    setNewAccName("");
  };

  const handleAddSubcategory = async () => {
    if (!subName.trim()) return;
    await db.categories.put({
      id: `cat-${subParent}-${crypto.randomUUID().slice(0, 6)}`,
      ledger_id: "local-default",
      parent_id: `cat-${subParent}`,
      key: subParent,
      name: subName.trim(),
      name_en: subName.trim(),
      kind: "expense",
      color: CATEGORY_COLORS[subParent],
      is_builtin: false,
    });
    setSubName("");
  };

  const handleAddRule = async () => {
    if (!ruleMerchant.trim()) return;
    await db.rules.put({
      id: crypto.randomUUID(),
      name: `${ruleMerchant.trim()} → ${t.categories[ruleCategory]}`,
      priority: rules.length + 1,
      enabled: true,
      when: { merchantContains: ruleMerchant.trim() },
      then: { category: ruleCategory },
      created_at: new Date().toISOString(),
    });
    setRuleMerchant("");
  };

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
      const valStr = getBudgetValue(k);
      if (k in budgetInputs || k === "total") {
        await localSaveBudget(
          k,
          Number(valStr) || 0,
          primaryCurrency,
          k === "total" ? rolloverEnabled : false
        );
      }
    }
    setBudgetSaved(true);
    setTimeout(() => setBudgetSaved(false), 2000);
  };

  const handleManualSync = async () => {
    setSyncMessage(null);
    const res = await triggerSync();
    setSyncMessage(
      res.error
        ? `Error: ${res.error}`
        : lang === "en"
          ? `Synced: ↑${res.pushed} pushed, ↓${res.pulled} pulled`
          : `同步完成：上传 ${res.pushed} 条，拉取 ${res.pulled} 条`
    );
  };

  const handleCleanupOrphans = async () => {
    const removed = await cleanupOrphanImages();
    const est = await getStorageEstimate();
    setStorageEst(est);
    setCleanupNotice(
      lang === "en"
        ? `Cleaned ${removed} orphan image blobs.`
        : `已回收 ${removed} 张孤儿图片缓存。`
    );
  };

  const handleSignOut = async () => {
    const wipeLocal = window.confirm(
      lang === "en"
        ? "Also clear local IndexedDB data on this device?"
        : "退出登录时是否同时清空本机 IndexedDB 缓存数据？"
    );
    if (isSupabaseConfigured()) {
      const supabase = createClient();
      await supabase.auth.signOut();
    }
    setCloudSyncEnabled(false);
    if (wipeLocal) await localClearAllData();
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Expense[];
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

  const handleSafeClearLocal = async () => {
    const confirmWord = window.prompt(
      lang === "en"
        ? 'A JSON backup will download automatically first. Type "DELETE" to permanently clear local data:'
        : '清空前会自动下载一份 JSON 备份。请输入 "DELETE" 确认清空本机所有数据：'
    );
    if (confirmWord !== "DELETE") return;
    if (expenses.length > 0) {
      exportExpensesJson(expenses);
    }
    await localClearAllData();
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {lang === "en" ? "Settings & Ledger" : "设置与账本管理"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {lang === "en"
            ? "Accounts, 2-level categories, auto-rules, budgets, local storage, and optional cloud sync."
            : "账户管理、两级自定义分类、自动分类规则、预算预测与本地/云同步设置。"}
        </p>
      </div>

      {/* 1. Accounts Manager */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Wallet className="h-4 w-4" />
            {lang === "en" ? "Accounts & Payment Methods" : "账户与支付方式"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="divide-y divide-border rounded-lg border border-border">
            {accounts.map((acc) => (
              <div
                key={acc.id}
                className="flex items-center justify-between px-3.5 py-2.5 text-xs"
              >
                <div>
                  <span className="font-medium">{acc.name}</span>
                  <span className="ml-2 text-muted-foreground uppercase">
                    {acc.type}
                  </span>
                </div>
                <span className="font-mono font-semibold">
                  {formatMoney(accountBalances.get(acc.id) ?? 0, acc.currency)}
                </span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <Input
              value={newAccName}
              onChange={(e) => setNewAccName(e.target.value)}
              placeholder={lang === "en" ? "New account name..." : "新账户名（如：汇丰储蓄）"}
              className="h-8 flex-1 text-xs"
            />
            <Select
              value={newAccType}
              onValueChange={(v) => setNewAccType(v as AccountType)}
            >
              <SelectTrigger className="h-8 w-24 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ewallet">E-Wallet</SelectItem>
                <SelectItem value="bank">Bank</SelectItem>
                <SelectItem value="credit">Credit</SelectItem>
                <SelectItem value="cash">Cash</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={newAccCurr}
              onValueChange={(v) => setNewAccCurr(v as Currency)}
            >
              <SelectTrigger className="h-8 w-20 text-xs">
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
            <Button size="sm" onClick={() => void handleAddAccount()} className="h-8 gap-1 text-xs">
              <Plus className="h-3.5 w-3.5" />
              {lang === "en" ? "Add" : "添加"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 2. Auto-Categorization Rules Engine */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-indigo-500" />
            {lang === "en" ? "Auto-Categorization Rules" : "自动分类规则引擎"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? "Applied automatically during receipt scanning, bill import, and manual entry."
              : "在识票、账单导入与手动记账三个入口自动生效（命中即停）。"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {rules.length > 0 && (
            <div className="divide-y divide-border rounded-lg border border-border">
              {rules.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between px-3 py-2 text-xs"
                >
                  <span className="font-medium">{r.name}</span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => void db.rules.delete(r.id)}
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Input
              value={ruleMerchant}
              onChange={(e) => setRuleMerchant(e.target.value)}
              placeholder={
                lang === "en"
                  ? "If merchant contains (e.g. Starbucks)"
                  : "商家包含关键词（如：星巴克 / 麦当劳）"
              }
              className="h-8 flex-1 text-xs"
            />
            <Select
              value={ruleCategory}
              onValueChange={(v) => setRuleCategory(v as ExpenseCategory)}
            >
              <SelectTrigger className="h-8 w-28 text-xs">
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
            <Button size="sm" onClick={() => void handleAddRule()} className="h-8 gap-1 text-xs">
              <Plus className="h-3.5 w-3.5" />
              {lang === "en" ? "Add Rule" : "新增规则"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 3. Custom Subcategories */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <FolderTree className="h-4 w-4" />
            {lang === "en" ? "Custom Subcategories" : "两级自定义分类"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {categories
              .filter((c) => c.parent_id !== null)
              .map((sub) => (
                <span
                  key={sub.id}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/50 px-2.5 py-0.5 text-xs"
                >
                  <span className="text-muted-foreground">
                    {t.categories[sub.key]} /
                  </span>
                  <span>{lang === "en" ? sub.name_en : sub.name}</span>
                </span>
              ))}
          </div>

          <div className="flex gap-2">
            <Select
              value={subParent}
              onValueChange={(v) => setSubParent(v as ExpenseCategory)}
            >
              <SelectTrigger className="h-8 w-28 text-xs">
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
            <Input
              value={subName}
              onChange={(e) => setSubName(e.target.value)}
              placeholder={lang === "en" ? "New subcategory..." : "新二级分类名（如：奶茶）"}
              className="h-8 flex-1 text-xs"
            />
            <Button size="sm" onClick={() => void handleAddSubcategory()} className="h-8 gap-1 text-xs">
              <Plus className="h-3.5 w-3.5" />
              {lang === "en" ? "Add" : "添加"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 4. Budgets */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {lang === "en" ? "Monthly Budgets" : "月度预算"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? `Amounts in ${primaryCurrency}. Leave blank to skip.`
              : `单位为 ${primaryCurrency}，留空表示不设限。`}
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
                  setBudgetInputs((prev) => ({ ...prev, total: e.target.value }))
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

          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={rolloverEnabled}
              onChange={(e) => setRolloverEnabled(e.target.checked)}
              className="accent-black"
            />
            <span>
              {lang === "en"
                ? "Roll over unspent budget from previous month"
                : "开启预算结转（上月未花完余额自动结转至本月）"}
            </span>
          </label>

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

      {/* 5. Primary Currency & FX */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base">
            {lang === "en" ? "Primary Currency & FX" : "主币种与汇率缓存"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? `Rates date: ${ratesDate}`
              : `汇率日期：${ratesDate}（新记账单自动锁定历史汇率）`}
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
              {lang === "en" ? "Refresh" : "刷新汇率"}
            </Button>
          </div>
          <p className="font-mono text-[11px] text-muted-foreground">
            1 USD ≈ {rates.HKD?.toFixed(2)} HKD · {rates.CNY?.toFixed(2)} CNY ·{" "}
            {rates.JPY?.toFixed(0)} JPY
          </p>
        </CardContent>
      </Card>

      {/* 6. Storage, Cloud Sync & Safe Backup */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            {cloudSyncEnabled && userEmail ? (
              <Cloud className="h-4 w-4 text-emerald-600" />
            ) : (
              <HardDrive className="h-4 w-4" />
            )}
            {lang === "en" ? "Local Storage, Sync & Backup" : "本地存储占用、云同步与安全备份"}
          </CardTitle>
          <CardDescription>
            {expenses.length} {lang === "en" ? "records" : "笔账单"} ·{" "}
            {storageEst
              ? `${storageEst.usageMB} MB / ${storageEst.quotaMB} MB`
              : "IndexedDB"}{" "}
            · {lang === "en" ? "Persist: " : "持久化："}
            {storagePersisted ? "ON" : "Standard"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {userEmail ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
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
                      ? "Local-Only"
                      : "纯本地模式"}
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleManualSync()}
                  disabled={syncing || !cloudSyncEnabled}
                  className="gap-1.5 text-xs"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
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
              {syncMessage && <p className="text-xs text-muted-foreground">{syncMessage}</p>}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 p-3 text-xs">
              <span>
                {lang === "en"
                  ? "Pure Local-Only Mode (zero login required)."
                  : "当前为纯本地隐私模式（免登录即用）。"}
              </span>
              <Button asChild size="sm" className="h-8 gap-1.5 text-xs">
                <Link href="/login">
                  <LogIn className="h-3.5 w-3.5" />
                  {lang === "en" ? "Sign In for Sync" : "登录开启云同步"}
                </Link>
              </Button>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              size="sm"
              variant="outline"
              onClick={() => exportExpensesJson(expenses)}
              disabled={expenses.length === 0}
              className="gap-1.5 text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              {lang === "en" ? "Export Backup" : "导出备份 (JSON)"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => exportExpensesCsv(expenses)}
              disabled={expenses.length === 0}
              className="gap-1.5 text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              {lang === "en" ? "Export Spreadsheet" : "导出表格 (CSV)"}
            </Button>
            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium hover:bg-secondary">
              <Upload className="h-3.5 w-3.5" />
              {lang === "en" ? "Restore Backup" : "恢复备份"}
              <input
                type="file"
                accept="application/json"
                onChange={handleImportJson}
                className="hidden"
              />
            </label>
          </div>

          {/* Collapsible Advanced / Technical Controls (hidden from beginners by default) */}
          <div className="pt-2 border-t border-border">
            <button
              type="button"
              onClick={() => setShowAdvancedSettings((v) => !v)}
              className="flex w-full items-center justify-between py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span>
                {lang === "en"
                  ? "Advanced Options (Shortcuts Webhook, Storage Cleanup, Reset)"
                  : "高级选项（快捷指令自动入账 / 存储清理 / 重置本机数据）"}
              </span>
              {showAdvancedSettings ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {showAdvancedSettings && (
              <div className="mt-3 space-y-3">
                {/* iOS Shortcuts / Webhook Guide */}
                <div className="rounded-xl border border-border bg-secondary/40 p-3 text-xs space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Smartphone className="h-3.5 w-3.5" />
                    {lang === "en"
                      ? "iOS Shortcuts / PayMe Quick Ingest"
                      : "iOS 快捷指令 / Apple Wallet 自动入账"}
                  </div>
                  <p className="text-muted-foreground leading-relaxed">
                    {lang === "en"
                      ? "In Apple Shortcuts, create an automation on Wallet Transaction and POST JSON { merchant, amount, currency } to /api/ingest/quick — or open /scan?ingest=1&merchant=...&amount=... directly."
                      : "在 iPhone「快捷指令」→「自动化」中监听 Apple Wallet 刷卡交易，直接打开链接 /scan?ingest=1&merchant=商户&amount=金额&currency=HKD，即可一键唤起确认保存。"}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCleanupOrphans()}
                    className="gap-1.5 text-xs"
                  >
                    {lang === "en" ? "Clean Unused Image Cache" : "清理闲置图片缓存"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleSafeClearLocal()}
                    className="gap-1.5 text-xs text-destructive hover:text-destructive border-destructive/30 ml-auto"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {lang === "en" ? "Reset Local Data" : "清空本机数据"}
                  </Button>
                </div>
                {cleanupNotice && (
                  <p className="text-xs text-emerald-600">{cleanupNotice}</p>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
