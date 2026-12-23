"use client";

import { db, getLocalImageBlob } from "@/lib/db/dexie";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { Expense, ReceiptExtractionResult } from "@/lib/types/expense";
import { getTodayISO } from "@/lib/types/expense";

const LAST_SYNCED_KEY = "rt_last_synced_at_v2";
const RECEIPT_BUCKET = "receipts";

export interface SyncResult {
  pushed: number;
  pulled: number;
  extractedOffline: number;
  error?: string;
}

export function getLastSyncedAt(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(LAST_SYNCED_KEY);
}

/**
 * Processes any receipts captured while offline:
 * sends their local image Blob to /api/receipts/extract and updates the local Dexie row.
 */
export async function processOfflineExtractions(): Promise<number> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return 0;

  const pending = await db.expenses
    .where("sync_status")
    .equals("pending_extract")
    .toArray();

  let count = 0;
  for (const exp of pending) {
    if (!exp.local_image_id) continue;
    const blob = await getLocalImageBlob(exp.local_image_id);
    if (!blob) continue;

    try {
      const dataUrl = await blobToDataUrl(blob);
      const res = await fetch("/api/receipts/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: dataUrl }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) continue;

      const list: ReceiptExtractionResult[] = json.data?.expenses ?? [];
      if (list.length === 0) continue;

      const first = list[0];
      await db.expenses.update(exp.id, {
        merchant_name: first.merchant_name || exp.merchant_name,
        transaction_date: first.date || exp.transaction_date || getTodayISO(),
        total_amount: first.total_amount > 0 ? first.total_amount : exp.total_amount,
        currency: first.currency || exp.currency,
        category: first.category || exp.category,
        items: first.items?.length ? first.items : exp.items,
        is_warranty: Boolean(first.is_warranty),
        warranty_months: first.warranty_months || (first.is_warranty ? 12 : 0),
        status: "confirmed",
        sync_status: exp.user_id !== "local" ? "pending" : "local_only",
        updated_at: new Date().toISOString(),
      });
      count++;
    } catch {
      // Keep pending_extract for next online attempt
    }
  }

  return count;
}

/**
 * Two-way incremental sync with Supabase (Last-Write-Wins):
 * 1. Process offline pending AI extractions
 * 2. Push local pending expenses & images to Supabase
 * 3. Pull remote rows with updated_at > last_synced_at and merge into Dexie
 */
export async function syncWithSupabase(): Promise<SyncResult> {
  const extractedOffline = await processOfflineExtractions();

  if (!isSupabaseConfigured()) {
    return { pushed: 0, pulled: 0, extractedOffline };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { pushed: 0, pulled: 0, extractedOffline };
  }

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { pushed: 0, pulled: 0, extractedOffline };
  }

  let pushed = 0;
  let pulled = 0;

  try {
    // 1. Push local pending or local_only expenses
    const toPush = await db.expenses
      .filter((e) => e.sync_status === "pending" || e.sync_status === "local_only")
      .toArray();

    for (const exp of toPush) {
      if (exp.is_deleted) {
        await supabase.from("expenses").delete().eq("id", exp.id);
        if (exp.receipt_image_path) {
          await supabase.storage
            .from(RECEIPT_BUCKET)
            .remove([exp.receipt_image_path]);
        }
        await db.expenses.delete(exp.id);
        pushed++;
        continue;
      }

      let remoteImagePath = exp.receipt_image_path;
      if (!remoteImagePath && exp.local_image_id) {
        const blob = await getLocalImageBlob(exp.local_image_id);
        if (blob) {
          const ym = (exp.transaction_date || getTodayISO()).slice(0, 7);
          const ext = blob.type.includes("jpeg") ? "jpg" : "webp";
          const candidatePath = `${user.id}/${ym}/${exp.id}.${ext}`;
          const { error: upErr } = await supabase.storage
            .from(RECEIPT_BUCKET)
            .upload(candidatePath, blob, {
              contentType: blob.type || "image/webp",
              upsert: true,
            });
          if (!upErr) {
            remoteImagePath = candidatePath;
          }
        }
      }

      const { error: upsertErr } = await supabase.from("expenses").upsert({
        id: exp.id,
        user_id: user.id,
        merchant_name: exp.merchant_name,
        transaction_date: exp.transaction_date,
        total_amount: exp.total_amount,
        currency: exp.currency,
        category: exp.category,
        items: exp.items,
        notes: exp.notes,
        tags: exp.tags,
        receipt_image_path: remoteImagePath,
        status: exp.status,
        updated_at: exp.updated_at,
      });

      if (!upsertErr) {
        await db.expenses.update(exp.id, {
          user_id: user.id,
          receipt_image_path: remoteImagePath,
          sync_status: "synced",
        });
        pushed++;
      }
    }

    await db.sync_queue.clear();

    // 2. Pull remote changes incrementally (Last-Write-Wins)
    const lastSynced = getLastSyncedAt();
    let pullQuery = supabase
      .from("expenses")
      .select("*")
      .order("updated_at", { ascending: true });

    if (lastSynced) {
      pullQuery = pullQuery.gt("updated_at", lastSynced);
    }

    const { data: remoteRows, error: pullErr } = await pullQuery;
    if (pullErr) throw new Error(pullErr.message);

    for (const row of remoteRows ?? []) {
      const local = await db.expenses.get(String(row.id));
      const remoteUpdated = String(row.updated_at ?? "");
      if (local && local.updated_at >= remoteUpdated) {
        continue; // Local is newer or equal (Last-Write-Wins)
      }

      const merged: Expense = {
        id: String(row.id),
        user_id: String(row.user_id),
        merchant_name: String(row.merchant_name ?? ""),
        transaction_date: String(row.transaction_date ?? "").slice(0, 10),
        total_amount: Number(row.total_amount ?? 0),
        currency: (row.currency ?? "HKD") as Expense["currency"],
        category: (row.category ?? "other") as Expense["category"],
        items: Array.isArray(row.items) ? row.items : [],
        notes: String(row.notes ?? ""),
        tags: Array.isArray(row.tags) ? row.tags : [],
        receipt_image_path: row.receipt_image_path ?? null,
        local_image_id: local?.local_image_id ?? null,
        image_hash: local?.image_hash ?? null,
        is_warranty: Boolean(row.is_warranty ?? local?.is_warranty ?? false),
        warranty_months: Number(
          row.warranty_months ?? local?.warranty_months ?? 0
        ),
        is_recurring: Boolean(row.is_recurring ?? local?.is_recurring ?? false),
        status: row.status === "draft" ? "draft" : "confirmed",
        sync_status: "synced",
        is_deleted: false,
        created_at: String(row.created_at ?? ""),
        updated_at: remoteUpdated,
      };
      await db.expenses.put(merged);
      pulled++;
    }

    if (typeof window !== "undefined") {
      localStorage.setItem(LAST_SYNCED_KEY, new Date().toISOString());
    }

    return { pushed, pulled, extractedOffline };
  } catch (err) {
    return {
      pushed,
      pulled,
      extractedOffline,
      error: err instanceof Error ? err.message : "Sync failed",
    };
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read blob"));
    reader.readAsDataURL(blob);
  });
}
