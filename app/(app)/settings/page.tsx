"use client";

import { BackupPasswordRequired, isEncryptedBackup } from "@/lib/backup-crypto";
import { resolveMetadataConflict } from "@/lib/db/meta-sync";
import type { MetaConflict } from "@/lib/db/meta-model";
import { convertAmount } from "@/lib/exchange-rates";
import { IncomeCategorySettings } from "@/components/expenses/IncomeCategorySettings";
import { reportingAmount } from "@/lib/ledger-money";
import { isValidReminderDate } from "@/lib/reminders";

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
import { exportExpensesCsv } from "@/lib/export-utils";
import {
  exportFullArchiveZip,
  inspectBackupFile,
  restoreFullArchive,
  type InspectedArchive,
} from "@/lib/full-backup";
import { downloadBlob } from "@/lib/export-utils";
import { TermTip } from "@/components/onboarding/TermTip";
import { getOnboardEvents, markTaskDone } from "@/lib/onboarding";
import { clearAllSampleData } from "@/lib/sample-data";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  CATEGORY_COLORS,
  CURRENCIES,
  EXPENSE_CATEGORIES,
  formatMoney,
  type AccountType,
  type Currency,
  type ExpenseCategory,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

function PaymentDueDateEditor({accountId, dueDate, lang}:{accountId:string;dueDate?:string;lang:string}) {
  const [date,setDate]=useState(dueDate ?? "");
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState(false);
  const en=lang==="en";
  const save=async(value:string)=>{
    if(value && !isValidReminderDate(value)) return;
    setSaving(true);setError(false);
    try { await db.accounts.update(accountId,{payment_due_date:value || undefined});setDate(value); }
    catch { setError(true); }
    finally { setSaving(false); }
  };
  return <div className="mt-2 space-y-1.5">
    <Label htmlFor={`due-${accountId}`} className="text-xs">{en?"Actual statement payment due date":"实际账单还款日"}</Label>
    <div className="flex flex-wrap items-center gap-2">
      <Input id={`due-${accountId}`} type="date" value={date} onChange={e=>setDate(e.target.value)} className="h-8 w-auto text-xs" disabled={saving}/>
      <Button type="button" size="sm" variant="outline" disabled={saving||date===(dueDate??"")||!isValidReminderDate(date)} onClick={()=>void save(date)}>{en?"Save":"保存"}</Button>
      {dueDate&&<Button type="button" size="sm" variant="ghost" disabled={saving} onClick={()=>void save("")}>{en?"Clear / paid":"清除 / 已还款"}</Button>}
    </div>
    <p className="text-xs text-muted-foreground">{en?"Enter the date from your statement. No date is assumed; update or clear it after payment.":"请填写真实账单上的日期，不会自动推算；还款后请更新或清除。"}</p>
    {error&&<p className="text-xs text-destructive">{en?"Unable to save date.":"保存日期失败。"}</p>}
  </div>;
}

const EMPTY_QUERY_ROWS: never[] = [];

export default function SettingsPage() {
  const { t, lang } = useI18n();
  const {
    storagePersisted,
    isStandalonePwa,
    isIOSDevice,
    canInstallPwa,
    promptInstallPwa,
    userEmail,
    cloudSyncEnabled,
    setCloudSyncEnabled,
    primaryCurrency,
    setPrimaryCurrency,
    rates,
    ratesDate,
    isOfflineFx,
    syncing,
    lastSyncedAt,
    syncError,
    triggerSync,
    refreshRates,
    activeLedgerId,
    userId,
  } = useLocalApp();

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
  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? EMPTY_QUERY_ROWS;
  const accounts =
    useLiveQuery(() => db.accounts.filter((a) => !a.archived).toArray(), []) ?? EMPTY_QUERY_ROWS;
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? EMPTY_QUERY_ROWS;
  const rules =
    useLiveQuery(() => db.rules.orderBy("priority").toArray(), []) ?? EMPTY_QUERY_ROWS;
  const syncConflicts =
    useLiveQuery(() => db.sync_conflicts.filter((c) => c.remote_snapshot.user_id === userId).toArray(), [userId]) ?? EMPTY_QUERY_ROWS;
  const metaConflicts=useLiveQuery(()=>db.sync_meta_conflicts.where("owner_id").equals(userId).toArray(),[userId])??EMPTY_QUERY_ROWS;

  const [storageEst, setStorageEst] = useState<{
    usageMB: number;
    quotaMB: number;
  } | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [exportingArchive, setExportingArchive] = useState(false);
  const [encryptArchive, setEncryptArchive] = useState(false);
  const [exportPassword, setExportPassword] = useState("");
  const [exportPasswordConfirm, setExportPasswordConfirm] = useState("");
  const [encryptedFile, setEncryptedFile] = useState<File | null>(null);
  const [restorePassword, setRestorePassword] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [replaceConfirm, setReplaceConfirm] = useState("");
  const [resetBackupSaved, setResetBackupSaved] = useState(false);
  const backupBusy = exportingArchive || inspecting || restoring;
  const [pendingArchive, setPendingArchive] = useState<InspectedArchive | null>(
    null
  );
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [showInstallSteps, setShowInstallSteps] = useState(false);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetConfirmInput, setResetConfirmInput] = useState("");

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
  const [budgetError, setBudgetError] = useState("");
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);

  useEffect(() => {
    getStorageEstimate().then(setStorageEst);
  }, [expenses.length]);

  useEffect(() => {
    const totalB = budgets.find((b) => b.category === "total");
    setRolloverEnabled(Boolean(totalB?.rollover));
  }, [budgets]);

  // Compute live balance per account
  const accountBalances = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of accounts) {
      map.set(acc.id, acc.opening_balance || 0);
    }
    for (const e of expenses) {
      if (e.status !== "confirmed" || e.is_deleted) continue;
      const txType = e.type ?? "expense";
      const accId = e.account_id || "acc-octopus";
      const account = accounts.find(a => a.id === accId);
      if (!account) continue;
      const amount = reportingAmount(e, account.currency, rates);
      if (txType === "expense") {
        map.set(accId, (map.get(accId) ?? 0) - amount);
      } else if (txType === "income" || txType === "refund") {
        map.set(accId, (map.get(accId) ?? 0) + amount);
      } else if (txType === "transfer") {
        map.set(accId, (map.get(accId) ?? 0) - amount);
        const destination = accounts.find(a => a.id === e.to_account_id);
        if (e.to_account_id && destination) {
          map.set(
            e.to_account_id,
            (map.get(e.to_account_id) ?? 0) + reportingAmount(e, destination.currency, rates)
          );
        }
      }
    }
    return map;
  }, [accounts, expenses, rates]);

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
    return found ? String(convertAmount(found.monthly_limit, found.currency, primaryCurrency, rates)) : "";
  };

  const handleSaveBudgets = async () => {
    setBudgetError("");
    setBudgetSaved(false);
    const keys: Array<"total" | ExpenseCategory> = ["total", ...EXPENSE_CATEGORIES];
    if (Object.values(budgetInputs).some(v => v.trim() !== "" && (!Number.isFinite(Number(v)) || Number(v) < 0))) {
      setBudgetError(lang === "en" ? "Enter a valid non-negative budget." : "请输入有效的非负预算金额。");
      return;
    }
    setBudgetSaving(true);
    try {
      await db.transaction("rw", db.budgets, async () => {
        for (const k of keys) {
          const existing = await db.budgets.get(k);
          if (k in budgetInputs) {
            await localSaveBudget(k, Number(budgetInputs[k]) || 0, primaryCurrency, k === "total" && rolloverEnabled);
          } else if (k === "total" && existing && Boolean(existing.rollover) !== rolloverEnabled) {
            await db.budgets.put({ ...existing, rollover: rolloverEnabled, updated_at: new Date().toISOString() });
          }
        }
      });
      setBudgetInputs({});
      setBudgetSaved(true);
    } catch {
      setBudgetError(lang === "en" ? "Could not save budgets. Please retry." : "预算保存失败，请重试。");
    } finally {
      setBudgetSaving(false);
    }
  };

  const handleManualSync = async () => {
    setSyncMessage(null);
    const res = await triggerSync();
    setSyncMessage(res.error?res.error:lang==="en"
      ? `Transactions: ${res.pushed} up / ${res.pulled} down; metadata: ${res.metadataPushed??0} up / ${res.metadataPulled??0} down; conflicts: ${res.conflicts+(res.metadataConflicts??0)}; receipts cached: ${res.imagesCached??0}.`
      : `账单上传 ${res.pushed} / 下载 ${res.pulled}；设置及流水上传 ${res.metadataPushed??0} / 下载 ${res.metadataPulled??0}；待处理冲突 ${res.conflicts+(res.metadataConflicts??0)}；缓存凭证 ${res.imagesCached??0} 张。`);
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
    if (syncing || backupBusy) return;
    setCloudSyncEnabled(false);
    if (isSupabaseConfigured()) {
      const supabase = createClient();
      await supabase.auth.signOut();
    }
    setShowSignOutConfirm(false);
  };

  const handleExportFullArchive = async () => {
    if(backupBusy || (encryptArchive && (exportPassword.length<12 || exportPassword!==exportPasswordConfirm))) return;
    setExportingArchive(true);
    setRestoreNotice(null);
    try {
      const manifest = await exportFullArchiveZip(userId,encryptArchive?exportPassword:undefined);
      markTaskDone("first_backup");
      setRestoreNotice(lang==="en"
        ? "Backup prepared: "+manifest.counts.expenses+" ledger records, "+manifest.counts.images+" images. Confirm the file was saved outside the app."
        : "备份已生成："+manifest.counts.expenses+" 条账本记录、"+manifest.counts.images+" 张凭证。请确认文件已保存在应用之外。");
      setExportPassword("");setExportPasswordConfirm("");
    } catch(err) {
      setRestoreNotice(err instanceof Error?err.message:"Backup failed.");
    } finally {setExportingArchive(false);}
  };

  const inspectSelectedBackup = async(file:File,password?:string) => {
    setInspecting(true);setRestoreNotice(null);setPendingArchive(null);setReplaceConfirm("");
    try {
      if(!password && await isEncryptedBackup(file)){
        setEncryptedFile(file);return;
      }
      const inspected=await inspectBackupFile(file,password);
      setPendingArchive(inspected);setEncryptedFile(null);setRestorePassword("");
    } catch(err){
      if(err instanceof BackupPasswordRequired)setEncryptedFile(file);
      else setRestoreNotice(err instanceof Error?err.message:"Invalid backup file.");
      setRestorePassword("");
    }finally{setInspecting(false);}
  };

  const handleSelectBackupFile = async(e:React.ChangeEvent<HTMLInputElement>)=>{
    const file=e.target.files?.[0];e.target.value="";
    if(!file||backupBusy)return;
    setEncryptedFile(null);setRestorePassword("");
    await inspectSelectedBackup(file);
  };

  const handleConfirmRestore = async(mode:"merge"|"replace")=>{
    if(!pendingArchive||!pendingArchive.checksumValid||syncing||backupBusy)return;
    if(mode==="replace"&&(replaceConfirm.trim()!=="REPLACE"||pendingArchive.source==="legacy-json"||pendingArchive.manifest.schema_version<3||pendingArchive.invalidRowsSkipped>0||Boolean(pendingArchive.missingImageReferences)))return;
    setRestoring(true);setRestoreNotice(null);
    try{
      setCloudSyncEnabled(false);
      const summary=await restoreFullArchive(pendingArchive,mode,false,userId);
      setPendingArchive(null);setReplaceConfirm("");
      setRestoreNotice((lang==="en"
        ?"Restored "+summary.expensesRestored+" ledger records and "+summary.imagesRestored+" images. "+summary.existingSkipped+" existing records kept; "+summary.imagesDeduplicated+" images deduplicated. Cloud sync paused."
        :"已恢复 "+summary.expensesRestored+" 条账本记录、"+summary.imagesRestored+" 张凭证；保留现有记录 "+summary.existingSkipped+" 条、图片去重 "+summary.imagesDeduplicated+" 张。云同步已暂停，请核对后重新开启。")+(summary.preferencesWarning?(lang==="en"?" Ledger restored but preferences could not be saved.":"账本已恢复，但偏好设置保存失败。"):""));
    }catch(error){setRestoreNotice(error instanceof Error?error.message:"Restore failed safely.");}
    finally{setRestoring(false);}
  };

  const handleResolveConflict = async (conflictId:string,choice:"local"|"remote")=>{
    const c=syncConflicts.find(x=>x.id===conflictId);if(!c)return;
    try{
      await db.transaction("rw",db.expenses,db.sync_conflicts,db.sync_queue,async()=>{
        const fresh=await db.sync_conflicts.get(conflictId),current=await db.expenses.get(c.expense_id);
        if(!fresh||!current||fresh.remote_snapshot.user_id!==userId||fresh.remote_snapshot.version!==c.remote_snapshot.version||fresh.remote_snapshot.updated_at!==c.remote_snapshot.updated_at)throw new Error("Conflict changed; review again.");
        if(current.version!==c.local_snapshot.version||current.updated_at!==c.local_snapshot.updated_at){
          await db.sync_conflicts.put({...fresh,local_snapshot:current});
          return;
        }
        if(choice==="remote"){
          if(fresh.remote_snapshot.is_deleted)await db.expenses.delete(current.id);
          else await db.expenses.put({...fresh.remote_snapshot,sync_status:"synced"});
          await db.sync_queue.where("entity_id").equals(current.id).delete();
        }else{
          await db.expenses.put({...current,version:Math.max(current.version??1,fresh.remote_snapshot.version??1)+1,sync_base_version:fresh.remote_snapshot.version,sync_base_updated_at:fresh.remote_snapshot.updated_at,user_id:userId,sync_status:"pending",updated_at:new Date().toISOString()});
        }
        await db.sync_conflicts.delete(conflictId);
      });
      if(cloudSyncEnabled)void triggerSync(false);
    }catch(error){setSyncMessage(error instanceof Error?error.message:"Conflict resolution failed.");}
  };
  const handleResolveMeta=async(conflict:MetaConflict,choice:"local"|"remote")=>{
    try{await resolveMetadataConflict(userId,conflict,choice);if(cloudSyncEnabled)void triggerSync(false);}
    catch(error){setSyncMessage(error instanceof Error?error.message:"Metadata conflict resolution failed.");}
  };

  const handleSafeClearLocal = async () => {
    if (resetConfirmInput.trim() !== "DELETE" || syncing || backupBusy || !resetBackupSaved) return;
    setRestoring(true);
    try {
      if (await db.expenses.filter(e => e.user_id !== "local" && e.user_id !== userId).count()) throw new Error("Other account records exist in this browser. Reset blocked.");
      const bound = await db.sync_state.get("device-owner");
      if(bound && bound.value !== userId) throw new Error("Sign in to the original cloud account before resetting this ledger.");
      setCloudSyncEnabled(false);
      if(navigator.locks) await navigator.locks.request("slipbook-cloud-sync",()=>localClearAllData());
      else await localClearAllData();
    } catch (error) {
      setRestoreNotice(error instanceof Error ? error.message : "Local reset failed.");
      return;
    } finally { setRestoring(false); }
    setShowResetConfirm(false);
    setResetConfirmInput("");setResetBackupSaved(false);
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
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
        <Button asChild size="sm" variant="outline" className="h-8 text-xs">
          <Link href="/help">
            {lang === "en"
              ? "New here? 3-minute guide →"
              : "第一次用？看 3 分钟上手 →"}
          </Link>
        </Button>
      </div>

      {/* P0-2 Persistent Storage Warning when browser has NOT granted persistent storage */}
      {!storagePersisted && (
        <div className="rounded-xl border border-amber-300 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 space-y-1">
          <p className="font-semibold">
            {lang === "en"
              ? "Browser persistent storage is not granted yet"
              : "浏览器尚未授予「防清理持久化存储」权限"}
          </p>
          <p className="text-amber-900/90 leading-relaxed">
            {lang === "en"
              ? "On iPhone Safari, website storage can be cleared after 7 inactive days unless you add Slipbook to your Home Screen. Please install to Home Screen and export a Full ZIP Backup monthly."
              : "iPhone Safari 如果连续 7 天未打开，可能会清理普通网页的本地数据。建议点底部「分享 → 添加到主屏幕」，并每月导出一份完整 ZIP 备份。"}
          </p>
        </div>
      )}

      {/* Install / Add to Home Screen Card */}
      <Card className="border-border shadow-none">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Smartphone className="h-4 w-4" />
            {lang === "en" ? "Add to Home Screen" : "添加到桌面（Add to Home Screen）"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? "Install Slipbook onto your phone or desktop for 1-tap launch, Share-to-Log, and protection against browser cache cleanup."
              : "将 Slipbook 作为独立应用安装到手机主屏或电脑桌面，支持离线启动、系统分享记账，并防止 Safari 7 天清理本地数据。"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isStandalonePwa ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                {lang === "en"
                  ? "Slipbook is already installed on your Home Screen / Desktop."
                  : "已安装到桌面并正在以独立应用模式运行 ✓"}
              </span>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={async () => {
                    setInstallMessage(null);
                    if (canInstallPwa) {
                      const res = await promptInstallPwa();
                      if (res === "accepted") {
                        setInstallMessage(
                          lang === "en"
                            ? "Installed! You can now open Slipbook from your home screen."
                            : "安装成功！现在可以从桌面直接打开 Slipbook。"
                        );
                      } else if (res === "dismissed") {
                        setInstallMessage(
                          lang === "en"
                            ? "Install prompt dismissed. You can install anytime from here."
                            : "已取消安装，随时可以在这里重新添加到桌面。"
                        );
                      }
                    } else {
                      setShowInstallSteps((v) => !v);
                    }
                  }}
                  className="h-9 gap-1.5 text-xs"
                >
                  <Download className="h-3.5 w-3.5" />
                  {canInstallPwa
                    ? lang === "en"
                      ? "Add to Home Screen"
                      : "一键安装到桌面"
                    : lang === "en"
                      ? "Add to Home Screen (Steps)"
                      : "添加到桌面（查看步骤）"}
                </Button>

                {!canInstallPwa && (
                  <span className="text-xs text-muted-foreground">
                    {isIOSDevice
                      ? lang === "en"
                        ? "Safari: Share → Add to Home Screen"
                        : "iPhone Safari：点底部「分享」→「添加到主屏幕」"
                      : lang === "en"
                        ? "Or click the install icon in your browser address bar"
                        : "也可点击浏览器地址栏右侧的安装图标"}
                  </span>
                )}
              </div>

              {installMessage && (
                <p className="text-xs text-emerald-700 font-medium">
                  {installMessage}
                </p>
              )}

              {showInstallSteps && (
                <div className="rounded-xl border border-border bg-secondary/40 p-3.5 text-xs space-y-2 text-muted-foreground leading-relaxed">
                  {isIOSDevice ? (
                    <ol className="list-decimal pl-4 space-y-1">
                      <li>
                        {lang === "en"
                          ? "Tap the Share button (square with upward arrow) at the bottom of Safari."
                          : "点击 Safari 底部中央的「分享」按钮（方框带向上箭头）。"}
                      </li>
                      <li>
                        {lang === "en"
                          ? 'Scroll down and tap "Add to Home Screen".'
                          : "向下滑动，点击「添加到主屏幕」。"}
                      </li>
                      <li>
                        {lang === "en"
                          ? 'Tap "Add" in the top-right corner.'
                          : "点击右上角「添加」，桌面上就会出现 Slipbook 应用图标。"}
                      </li>
                    </ol>
                  ) : (
                    <ol className="list-decimal pl-4 space-y-1">
                      <li>
                        <strong className="text-foreground">Chrome / Edge：</strong>
                        {lang === "en"
                          ? 'Click the Install icon (⊕) at the right end of the address bar, or open menu (⋮) → "Install Slipbook" / "Add to Home Screen".'
                          : "点击地址栏右侧的「安装」图标，或打开右上角菜单（⋮）→「安装 Slipbook / 添加到主屏幕」。"}
                      </li>
                      <li>
                        <strong className="text-foreground">iPhone / iPad Safari：</strong>
                        {lang === "en"
                          ? 'Tap Share → "Add to Home Screen" → "Add".'
                          : "点底部「分享」→「添加到主屏幕」→「添加」。"}
                      </li>
                      <li>
                        <strong className="text-foreground">Mac Safari：</strong>
                        {lang === "en"
                          ? 'Menu bar File → "Add to Dock…".'
                          : "顶部菜单栏「文件」→「添加到程序坞」。"}
                      </li>
                    </ol>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 1. Accounts Manager */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Wallet className="h-4 w-4" />
            {lang === "en" ? "Accounts & Payment Methods" : "账户与支付方式"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">{lang === "en" ? "Cross-currency balances are estimates based on available exchange rates." : "跨币种账户余额按可用汇率估算。"}</p>
          <div className="divide-y divide-border rounded-lg border border-border">
            {accounts.map((acc) => (
              <div
                key={acc.id}
                className="px-3.5 py-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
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
                {acc.type==="credit" && activeLedgerId!=="sandbox" && <PaymentDueDateEditor key={`${acc.id}-${acc.payment_due_date??""}`} accountId={acc.id} dueDate={acc.payment_due_date} lang={lang}/>}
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

      <IncomeCategorySettings />

      {/* 4. Budgets */}
      <Card id="budgets">
        <CardHeader>
          <CardTitle className="text-base">
            {lang === "en" ? "Monthly Budgets" : "月度预算"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? `Amounts shown in ${primaryCurrency}. Clear a field or set it to zero to remove its limit.`
              : `显示币种为 ${primaryCurrency}，清空或设为 0 可删除限额。`}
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
                ? "Estimate one-month rollover using the current limit and prior recorded spending"
                : "按当前限额及上月已记录支出估算单月结转"}
            </span>
          </label>

          {budgetError && <p role="alert" className="text-xs text-destructive">{budgetError}</p>}
          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" disabled={budgetSaving} onClick={() => void handleSaveBudgets()}>
              {budgetSaving ? (lang === "en" ? "Saving…" : "保存中…") : (lang === "en" ? "Save Budgets" : "保存预算")}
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
              ? `Rates date: ${ratesDate}${isOfflineFx ? " (offline estimate)" : ""}`
              : `汇率日期：${ratesDate}${isOfflineFx ? "（离线估算汇率）" : "（新记账单自动锁定历史汇率）"}`}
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
            <TermTip term="local_first" />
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
                  onClick={() => setShowSignOutConfirm((v) => !v)}
                  className="gap-1.5 text-xs text-muted-foreground"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {lang === "en" ? "Sign Out" : "退出账号"}
                </Button>
              </div>
              {!cloudSyncEnabled && (
                <p className="text-xs text-muted-foreground" role="status">
                  {lang === "en"
                    ? "Signed in, but cloud sync is off. Click Local-Only above to enable sync; Sync Now will then become available."
                    : "已登录，但云同步尚未开启。点击上方「纯本地模式」开启同步，即可使用「立即同步」。"}
                </p>
              )}
              {showSignOutConfirm && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/40 p-2.5 text-xs">
                  <span>
                    {lang === "en"
                      ? "Sign out and keep your local data?"
                      : "退出账号并保留本机数据？"}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleSignOut()}
                    disabled={syncing||backupBusy}
                    className="h-7 text-xs"
                  >
                    {lang === "en" ? "Sign Out (Keep Local)" : "仅退出（保留本机）"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={()=>setShowSignOutConfirm(false)}>{lang==="en"?"Cancel":"取消"}</Button>
                </div>
              )}
              {(syncMessage||syncError)&&<p className="text-xs text-muted-foreground">{syncMessage??syncError}</p>}
              <p className="text-xs text-muted-foreground">{lang==="en"?"Cloud sync includes ledger, accounts, categories, budgets, rules, statements, reports, monthly summaries and receipt images. Use a separate browser profile for another account.":"云同步涵盖账单、账户、分类、预算、规则、流水、报告、月结及凭证。换用其他账号时请使用独立浏览器配置。"} </p>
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

          {metaConflicts.length>0&&<div className="rounded-xl border border-amber-300 p-3 space-y-2 text-xs">
            <p className="font-semibold">{lang==="en"?"Settings and statement conflicts":"设置与流水同步冲突"} ({metaConflicts.length})</p>
            {metaConflicts.map(c=><div key={c.key} className="rounded-lg border p-2.5 space-y-2">
              <p className="font-medium">{c.kind} · {c.record_id}</p>
              <details><summary>{lang==="en"?"Compare local and cloud":"比较本地与云端"}</summary><div className="grid gap-2 sm:grid-cols-2"><div><p>{lang==="en"?"Local":"本地"}</p><pre className="whitespace-pre-wrap break-all max-h-40 overflow-auto">{c.local_payload===null?(lang==="en"?"Deleted":"已删除"):JSON.stringify(c.local_payload,null,2)}</pre></div><div><p>{lang==="en"?"Cloud":"云端"}</p><pre className="whitespace-pre-wrap break-all max-h-40 overflow-auto">{c.remote.payload===null?(lang==="en"?"Deleted":"已删除"):JSON.stringify(c.remote.payload,null,2)}</pre></div></div></details>
              <div className="flex gap-2"><Button variant="outline" size="sm" disabled={syncing} onClick={()=>void handleResolveMeta(c,"local")}>{lang==="en"?"Keep local":"保留本地"}</Button><Button variant="outline" size="sm" disabled={syncing} onClick={()=>void handleResolveMeta(c,"remote")}>{lang==="en"?"Use cloud":"使用云端"}</Button></div>
            </div>)}
          </div>}

          {syncConflicts.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/50 p-3 space-y-2 text-xs">
              <p className="font-semibold text-amber-900">
                {lang === "en"
                  ? `Sync Conflicts (${syncConflicts.length} waiting for review)`
                  : `同步冲突待处理（${syncConflicts.length} 笔）`}
              </p>
              {syncConflicts.map((c) => (
                <div
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-2.5"
                >
                  <div>
                    <p className="font-medium">
                      {c.local_snapshot.merchant_name} ({formatMoney(c.local_snapshot.total_amount, c.local_snapshot.currency)})
                      {" vs "}
                      {c.remote_snapshot.is_deleted?(lang==="en"?"Deleted in cloud":"云端已删除"):`${c.remote_snapshot.merchant_name} (${formatMoney(c.remote_snapshot.total_amount,c.remote_snapshot.currency)})`}
                    </p>
                    <p className="text-muted-foreground">{c.reason}</p><details><summary>{lang==="en"?"Compare fields":"查看字段差异"}</summary><div className="grid gap-2 sm:grid-cols-2"><pre className="whitespace-pre-wrap break-all max-h-40 overflow-auto">{JSON.stringify(c.local_snapshot,null,2)}</pre><pre className="whitespace-pre-wrap break-all max-h-40 overflow-auto">{JSON.stringify(c.remote_snapshot,null,2)}</pre></div></details>
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={syncing}
                      onClick={() => void handleResolveConflict(c.id, "local")}
                      className="h-7 text-xs"
                    >
                      {lang === "en" ? "Keep Local" : "保留本机"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={syncing}
                      onClick={() => void handleResolveConflict(c.id, "remote")}
                      className="h-7 text-xs"
                    >
                      {lang === "en" ? "Use Cloud" : "采用云端"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2 border-t border-border pt-3">
            <label className="flex items-center gap-2 text-xs font-medium">
              <input type="checkbox" checked={encryptArchive} disabled={backupBusy} onChange={e=>{setEncryptArchive(e.target.checked);setExportPassword("");setExportPasswordConfirm("");}}/>
              {lang==="en"?"Encrypt backup with password":"使用密码加密备份"}
            </label>
            {encryptArchive&&<div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input type="password" autoComplete="new-password" maxLength={256} value={exportPassword} onChange={e=>setExportPassword(e.target.value)} placeholder={lang==="en"?"Password (12+ characters)":"密码（至少 12 个字符）"} disabled={backupBusy}/>
                <Input type="password" autoComplete="new-password" maxLength={256} value={exportPasswordConfirm} onChange={e=>setExportPasswordConfirm(e.target.value)} placeholder={lang==="en"?"Confirm password":"再次输入密码"} disabled={backupBusy}/>
              </div>
              <p className="text-xs text-muted-foreground">{lang==="en"?"Encrypted .slipbook files require the same password to restore. Passwords cannot be recovered. Encrypted ZIP limit: 100 MB.":"加密 .slipbook 文件必须使用原密码恢复，密码无法找回。加密包上限 100 MB。"}</p>
            </div>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={()=>void handleExportFullArchive()} disabled={backupBusy||syncing||(encryptArchive&&(exportPassword.length<12||exportPassword!==exportPasswordConfirm))} className="gap-1.5 text-xs">
                <Download className="h-3.5 w-3.5"/>{exportingArchive?(lang==="en"?"Packaging…":"正在打包…"):encryptArchive?(lang==="en"?"Encrypted full backup":"加密完整备份"):(lang==="en"?"Full backup (ZIP + images)":"完整备份（ZIP + 原图）")}
              </Button>
              <Button size="sm" variant="outline" onClick={()=>exportExpensesCsv(expenses)} disabled={expenses.length===0||backupBusy} className="gap-1.5 text-xs"><Download className="h-3.5 w-3.5"/>{lang==="en"?"Export CSV":"导出 CSV"}</Button>
              <label className="relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium hover:bg-secondary overflow-hidden">
                <Upload className="h-3.5 w-3.5 pointer-events-none"/><span>{inspecting?(lang==="en"?"Verifying…":"正在校验…"):(lang==="en"?"Restore backup":"恢复备份")}</span>
                <input type="file" accept=".zip,.json,.slipbook,application/zip,application/json,application/octet-stream" disabled={backupBusy} onChange={handleSelectBackupFile} className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"/>
              </label>
            </div>
            <p className="text-xs text-muted-foreground">{lang==="en"?"Full backup includes the real ledger, accounts, rules, statements, reports and receipt originals. Missing cloud images stop export instead of being silently omitted.":"完整备份包含真实账本、账户、规则、流水、报告及凭证原图。若云端凭证无法下载，备份会中止而不是静默遗漏。"}</p>
          </div>
          {encryptedFile&&<div className="rounded-xl border border-border p-3 space-y-2 text-xs">
            <p className="font-medium">{lang==="en"?"Decrypt backup":"解锁加密备份"}</p>
            <Input type="password" autoComplete="off" maxLength={256} value={restorePassword} onChange={e=>setRestorePassword(e.target.value)} placeholder={lang==="en"?"Backup password":"备份密码"} disabled={inspecting}/>
            <div className="flex gap-2"><Button size="sm" disabled={!restorePassword||inspecting} onClick={()=>void inspectSelectedBackup(encryptedFile,restorePassword)}>{lang==="en"?"Verify password":"解锁并校验"}</Button><Button size="sm" variant="ghost" disabled={inspecting} onClick={()=>{setEncryptedFile(null);setRestorePassword("");}}>{lang==="en"?"Cancel":"取消"}</Button></div>
          </div>}
          {restoreNotice&&<p role="status" className="rounded-lg bg-secondary px-3 py-2 text-xs text-foreground">{restoreNotice}</p>}
          {pendingArchive&&<div className="rounded-xl border border-border bg-secondary/40 p-3.5 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2"><span className="font-semibold">{lang==="en"?"Backup preview":"备份恢复预览"}</span>
              <span className={pendingArchive.source==="legacy-json"?"text-amber-600":"text-emerald-700"}>{pendingArchive.source==="legacy-json"?(lang==="en"?"Legacy JSON (no original checksum)":"旧 JSON · 无原始校验值"):(lang==="en"?"Data and images verified":"账目及原图校验通过")}</span></div>
            <p className="text-muted-foreground">v{pendingArchive.manifest.schema_version} · {pendingArchive.source==="legacy-json"?(lang==="en"?"Legacy import":"旧格式导入"):pendingArchive.manifest.exported_at.slice(0,19).replace("T"," ")}</p>
            <p>{pendingArchive.data.expenses.length} {lang==="en"?"ledger records":"条账本记录"} · {pendingArchive.manifest.images.length} {lang==="en"?"images":"张原图"} · {pendingArchive.data.accounts.length} {lang==="en"?"accounts":"个账户"} · {pendingArchive.data.statement_txns.length} {lang==="en"?"statement rows":"条流水"} · {pendingArchive.data.reports?.length??0} {lang==="en"?"reports":"份报告"}</p>
            {(pendingArchive.invalidRowsSkipped>0||Boolean(pendingArchive.missingImageReferences))&&<p className="text-amber-700">{lang==="en"?"Legacy backup is incomplete. Invalid rows: ":"旧备份不完整，无效记录："}{pendingArchive.invalidRowsSkipped} · {lang==="en"?"missing receipt references: ":"缺少凭证："}{pendingArchive.missingImageReferences??0}。{lang==="en"?"Merge only.":"仅支持合并恢复。"}</p>}
            {pendingArchive.manifest.schema_version<3&&<p className="text-amber-700">{lang==="en"?"Older ZIP archives support merge only because they do not include every current data type.":"旧版 ZIP 未包含全部现有数据类型，仅支持合并恢复。"}</p>}
            <p className="text-muted-foreground">{lang==="en"?"Merge adds missing records only; existing entries, settings and deletions are preserved. Sync pauses during restore.":"合并仅补充缺失记录，保留现有账单、设置和已知删除记录；恢复期间暂停云同步。"}</p>
            <Button size="sm" disabled={syncing||backupBusy||!pendingArchive.checksumValid} onClick={()=>void handleConfirmRestore("merge")}>{restoring?(lang==="en"?"Restoring…":"正在恢复…"):(lang==="en"?"Merge missing records":"合并缺失记录")}</Button>
            {pendingArchive.source!=="legacy-json"&&pendingArchive.manifest.schema_version>=3&&!pendingArchive.invalidRowsSkipped&&!pendingArchive.missingImageReferences&&<div className="border-t border-border pt-2 space-y-2">
              <p className="text-destructive">{lang==="en"?"Replace deletes all current local ledger data, including unsynced records and sample data. Save a separate backup first, then type REPLACE.":"覆盖将删除当前全部本地账本数据，包括未同步账目及演示数据。请先另存一份备份，确认后输入 REPLACE。"}</p>
              <div className="flex flex-wrap gap-2"><Input value={replaceConfirm} onChange={e=>setReplaceConfirm(e.target.value)} placeholder="REPLACE" className="w-32 h-8" disabled={backupBusy}/><Button size="sm" variant="destructive" disabled={syncing||backupBusy||replaceConfirm.trim()!=="REPLACE"} onClick={()=>void handleConfirmRestore("replace")}>{lang==="en"?"Replace local data":"覆盖本地数据"}</Button></div>
            </div>}
            <Button size="sm" variant="ghost" disabled={backupBusy} onClick={()=>{setPendingArchive(null);setReplaceConfirm("");}}>{lang==="en"?"Cancel":"取消"}</Button>
          </div>}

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
                    onClick={async () => {
                      const n = await clearAllSampleData();
                      setCleanupNotice(
                        lang === "en"
                          ? `Cleared ${n} sample records.`
                          : `已清理 ${n} 笔示例数据。`
                      );
                    }}
                    className="gap-1.5 text-xs"
                  >
                    {lang === "en" ? "Clear Sample Data" : "清理所有示例数据"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const events = getOnboardEvents();
                      const blob = new Blob([JSON.stringify(events, null, 2)], {
                        type: "application/json",
                      });
                      downloadBlob(blob, "slipbook-diagnostics.json");
                    }}
                    className="gap-1.5 text-xs"
                  >
                    {lang === "en" ? "Export Diagnostics" : "导出诊断日志"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setShowResetConfirm((v) => !v)}
                    className="gap-1.5 text-xs text-destructive hover:text-destructive border-destructive/30 ml-auto"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {lang === "en" ? "Reset Local Data" : "清空本机数据"}
                  </Button>
                </div>
                {showResetConfirm && (
                  <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 space-y-2 text-xs">
                    <p className="text-destructive font-medium">
                      {lang === "en"
                        ? 'Save a separate full backup first. Type DELETE only after confirming it was saved:'
                        : '请先另存完整备份，确认文件保存成功后再输入 DELETE：'}
                    </p>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={resetBackupSaved} onChange={e=>setResetBackupSaved(e.target.checked)}/>{lang==="en"?"I have saved a backup outside the app":"我已将备份保存至应用之外"}</label>
                    <div className="flex items-center gap-2">
                      <Input
                        value={resetConfirmInput}
                        onChange={(e) => setResetConfirmInput(e.target.value)}
                        placeholder="DELETE"
                        className="h-8 w-36 font-mono text-xs bg-card"
                      />
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={resetConfirmInput.trim() !== "DELETE" || syncing || backupBusy || !resetBackupSaved}
                        onClick={() => void handleSafeClearLocal()}
                        className="h-8 text-xs"
                      >
                        {lang === "en" ? "Confirm Reset" : "确认清空"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setShowResetConfirm(false);
                          setResetConfirmInput("");setResetBackupSaved(false);
                        }}
                        className="h-8 text-xs"
                      >
                        {lang === "en" ? "Cancel" : "取消"}
                      </Button>
                    </div>
                  </div>
                )}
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
