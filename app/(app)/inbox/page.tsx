"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  CheckCircle2,
  Inbox,
  Trash2,
  AlertTriangle,
  ScanLine,
  Edit3,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  db,
  getLocalImageBlob,
  localDeleteExpense,
  localUpdateExpense,
} from "@/lib/db/dexie";
import {
  formatMoney,
  type Expense,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";

export default function InboxPage() {
  const { lang } = useI18n();
  const { activeLedgerId, userId, cloudSyncEnabled, isOnline, triggerSync } =
    useLocalApp();

  const drafts =
    useLiveQuery(
      () =>
        db.expenses
          .orderBy("updated_at")
          .reverse()
          .filter(
            (e) =>
              !e.is_deleted &&
              (e.user_id === "local" || e.user_id === userId) && (e.ledger_id || "local-default") === activeLedgerId &&
              e.status === "draft"
          )
          .toArray(),
      [activeLedgerId, userId]
    ) ?? [];

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editMerchant, setEditMerchant] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editDate, setEditDate] = useState("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const startEdit = async (exp: Expense) => {
    if (previewUrl?.startsWith("blob:")) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setEditingId(exp.id);
    setEditMerchant(exp.merchant_name);
    setEditAmount(String(exp.total_amount));
    setEditDate(exp.transaction_date);

    if (exp.local_image_id) {
      const blob = await getLocalImageBlob(exp.local_image_id, false);
      if (blob) setPreviewUrl(URL.createObjectURL(blob));
    }
  };

  const handleConfirmOne = async (exp: Expense) => {
    await localUpdateExpense(exp.id, { status: "confirmed" }, cloudSyncEnabled);
    if (cloudSyncEnabled && isOnline) void triggerSync();
    if (editingId === exp.id) setEditingId(null);
  };

  const handleSaveEditAndConfirm = async (exp: Expense) => {
    const amt = Number(editAmount);
    if (!editMerchant.trim() || !Number.isFinite(amt) || amt <= 0) return;
    await localUpdateExpense(
      exp.id,
      {
        merchant_name: editMerchant.trim(),
        total_amount: Number(amt.toFixed(2)),
        transaction_date: editDate || exp.transaction_date,
        status: "confirmed",
      },
      cloudSyncEnabled
    );
    if (cloudSyncEnabled && isOnline) void triggerSync();
    setEditingId(null);
  };

  const handleConfirmAll = async () => {
    for (const d of drafts) {
      if (d.total_amount > 0 && d.merchant_name.trim()) {
        await localUpdateExpense(
          d.id,
          { status: "confirmed" },
          cloudSyncEnabled
        );
      }
    }
    if (cloudSyncEnabled && isOnline) void triggerSync();
  };

  const handleDelete = async (id: string) => {
    await localDeleteExpense(id, cloudSyncEnabled);
    if (editingId === id) setEditingId(null);
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
            <Inbox className="h-5 w-5" />
            {lang === "en" ? "Review Inbox" : "待确认箱"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {lang === "en"
              ? "Low-confidence scans, receipt math mismatches, and offline captures land here before entering your ledger."
              : "识别拿不准、金额校验有差额、或离线拍下的小票会先停在这里，你确认无误后才正式入账。"}
          </p>
        </div>

        {drafts.length > 1 && (
          <Button
            size="sm"
            onClick={() => void handleConfirmAll()}
            className="h-8 gap-1.5 text-xs"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {lang === "en"
              ? `Confirm All Valid (${drafts.length})`
              : `全部确认入账 (${drafts.length})`}
          </Button>
        )}
      </div>

      {drafts.length === 0 ? (
        <Card className="border-border shadow-none py-10">
          <CardContent className="flex flex-col items-center justify-center gap-3 text-center">
            <CheckCircle2 className="h-9 w-9 text-emerald-600" />
            <p className="text-sm font-medium">
              {lang === "en"
                ? "Inbox zero — every receipt is confirmed!"
                : "待确认箱已清空，所有小票都已核对入账！"}
            </p>
            <div className="flex gap-2 pt-1">
              <Button asChild size="sm" className="h-8 text-xs gap-1.5">
                <Link href="/scan">
                  <ScanLine className="h-3.5 w-3.5" />
                  {lang === "en" ? "Scan Receipt" : "去拍一张"}
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline" className="h-8 text-xs">
                <Link href="/expenses">
                  {lang === "en" ? "View Ledger" : "查看账单"}
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {drafts.map((item) => {
            const isEditing = editingId === item.id;
            const isOfflinePending = item.sync_status === "pending_extract";
            const hasMathWarning = item.tags?.includes("math-mismatch");
            const isLowConf = item.tags?.includes("low-confidence");

            return (
              <Card
                key={item.id}
                className="border-amber-300/80 bg-card shadow-none"
              >
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <CardTitle className="text-base">
                        {item.merchant_name ||
                          (lang === "en" ? "(Missing Merchant)" : "（待补商家）")}
                      </CardTitle>
                      <CardDescription className="font-mono text-xs">
                        {item.transaction_date} ·{" "}
                        <span className="text-foreground font-semibold">
                          {formatMoney(item.total_amount, item.currency)}
                        </span>
                      </CardDescription>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {isOfflinePending && (
                        <Badge
                          variant="outline"
                          className="border-amber-300 bg-amber-50 text-amber-800 text-[10px]"
                        >
                          {lang === "en" ? "Waiting for network" : "联网后自动识别"}
                        </Badge>
                      )}
                      {hasMathWarning && (
                        <Badge
                          variant="outline"
                          className="border-orange-300 bg-orange-50 text-orange-800 text-[10px]"
                        >
                          {lang === "en" ? "Math mismatch" : "金额校验有差额"}
                        </Badge>
                      )}
                      {isLowConf && (
                        <Badge
                          variant="outline"
                          className="border-amber-300 bg-amber-50 text-amber-800 text-[10px]"
                        >
                          {lang === "en" ? "Check fields" : "低置信度待核对"}
                        </Badge>
                      )}
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3">
                  {item.notes && (
                    <div className="flex items-start gap-2 rounded-lg bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600" />
                      <span>{item.notes}</span>
                    </div>
                  )}

                  {isEditing ? (
                    <div className="space-y-3 rounded-xl border border-border bg-secondary/30 p-3">
                      {previewUrl && (
                        <img
                          src={previewUrl}
                          alt="Receipt"
                          className="max-h-52 w-full rounded-lg border border-border object-contain bg-background"
                        />
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <Input
                          value={editMerchant}
                          onChange={(e) => setEditMerchant(e.target.value)}
                          placeholder={lang === "en" ? "Merchant" : "商家名称"}
                          className="h-8 text-xs"
                        />
                        <Input
                          type="number"
                          step="0.01"
                          value={editAmount}
                          onChange={(e) => setEditAmount(e.target.value)}
                          placeholder={lang === "en" ? "Amount" : "金额"}
                          className="h-8 text-xs font-mono"
                        />
                        <Input
                          type="date"
                          value={editDate}
                          onChange={(e) => setEditDate(e.target.value)}
                          className="h-8 text-xs font-mono"
                        />
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          onClick={() => void handleSaveEditAndConfirm(item)}
                          className="h-8 gap-1 text-xs"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {lang === "en" ? "Save & Confirm" : "保存并正式入账"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setEditingId(null)}
                          className="h-8 text-xs"
                        >
                          {lang === "en" ? "Cancel" : "取消"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      {item.total_amount > 0 && item.merchant_name.trim() && (
                        <Button
                          size="sm"
                          onClick={() => void handleConfirmOne(item)}
                          className="h-8 gap-1.5 text-xs"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {lang === "en" ? "Confirm & Log" : "确认入账"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void startEdit(item)}
                        className="h-8 gap-1.5 text-xs"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        {lang === "en" ? "Check / Edit" : "核对并修改"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleDelete(item.id)}
                        className="h-8 gap-1 text-xs text-muted-foreground hover:text-destructive ml-auto"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {lang === "en" ? "Discard" : "丢弃"}
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
