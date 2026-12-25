"use client";

import { useRef, useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { localAttachReceipt } from "@/lib/db/dexie";
import { compressReceiptImage } from "@/lib/image-compression";
import { computeBlobSha256 } from "@/lib/duplicate-detection";
import { computePerceptualDHash } from "@/lib/perceptual-hash";
import { useLocalApp } from "@/lib/local-mode";
import { useI18n } from "@/lib/i18n";
import type { Expense } from "@/lib/types/expense";

export function ReceiptAttachment({ expense, onAttached }: {
  expense: Expense;
  onAttached?: (expense: Expense) => void;
}) {
  const { lang } = useI18n();
  const { userId, activeLedgerId, cloudSyncEnabled, isOnline, triggerSync } = useLocalApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const zh = lang !== "en";
  async function attach(file: File) {
    if (inFlight.current) return;
    setError("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024) {
      setError(zh ? "请选择 20 MB 以内的 JPEG、PNG 或 WebP 图片。" : "Choose a JPEG, PNG or WebP image up to 20 MB.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const { blob, thumbnailBlob } = await compressReceiptImage(file, { maxWidth: 1600, maxHeight: 2400, quality: 0.85 });
      const [sha256, perceptualHash] = await Promise.all([computeBlobSha256(blob), computePerceptualDHash(blob)]);
      const updated = await localAttachReceipt(expense.id, userId, activeLedgerId,
        { blob, thumbnailBlob, sha256, perceptualHash }, cloudSyncEnabled);
      onAttached?.(updated);
      if (cloudSyncEnabled && isOnline && activeLedgerId !== "sandbox") void triggerSync();
    } catch {
      setError(zh ? "补传失败，请确认图片有效、记录仍可编辑后重试。" : "Unable to attach. Check the image and expense, then try again.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1">
      <label className="relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-accent focus-within:ring-2 focus-within:ring-ring">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
        {busy ? (zh ? "正在保存…" : "Saving…") : (zh ? "补传小票" : "Attach receipt")}
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
          aria-label={zh ? "补传小票" : "Attach receipt"}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file) void attach(file); }} />
      </label>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
