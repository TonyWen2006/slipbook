"use client";

import { db, getLocalImageBlob } from "@/lib/db/dexie";
import { fromRemoteExpense, toRemoteExpense } from "@/lib/db/sync-mapper";
import { fetchAiEndpoint } from "@/lib/api-client";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { ReceiptExtractionResult } from "@/lib/types/expense";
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
      const res = await fetchAiEndpoint("/api/receipts/extract", {
        imageBase64: dataUrl,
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
        status: "draft", // Lands in Review Queue for user confirmation
        sync_status: exp.user_id !== "local" ? "pending" : "local_only",
        updated_at: new Date().toISOString(),
      });
      count++;
    } catch {
      // Retain pending_extract for next retry
    }
  }

  return count;
}

/**
 * Two-way incremental sync with Supabase:
 * - Preserves ALL v2 ledger fields via toRemoteExpense / fromRemoteExpense
 * - Deletes sync_queue items only after individual success (never unconditional clear)
 * - Advances cursor using MAX server updated_at (immune to client clock skew)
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
        const { error: delErr } = await supabase
          .from("expenses")
          .delete()
          .eq("id", exp.id);
        if (!delErr) {
          if (exp.receipt_image_path) {
            await supabase.storage
              .from(RECEIPT_BUCKET)
              .remove([exp.receipt_image_path]);
          }
          await db.expenses.delete(exp.id);
          await db.sync_queue.where("entity_id").equals(exp.id).delete();
          pushed++;
        }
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

      const payload = toRemoteExpense(exp, user.id, remoteImagePath);
      const { error: upsertErr } = await supabase
        .from("expenses")
        .upsert(payload);

      if (!upsertErr) {
        await db.expenses.update(exp.id, {
          user_id: user.id,
          receipt_image_path: remoteImagePath,
          sync_status: "synced",
        });
        await db.sync_queue.where("entity_id").equals(exp.id).delete();
        pushed++;
      }
    }

    // 2. Pull remote changes incrementally using server updated_at cursor
    const lastSynced = getLastSyncedAt();
    let pullQuery = supabase
      .from("expenses")
      .select("*")
      .order("updated_at", { ascending: true })
      .order("id", { ascending: true });

    if (lastSynced) {
      pullQuery = pullQuery.gt("updated_at", lastSynced);
    }

    const { data: remoteRows, error: pullErr } = await pullQuery;
    if (pullErr) throw new Error(pullErr.message);

    let maxServerUpdatedAt = lastSynced;

    for (const row of remoteRows ?? []) {
      const remoteUpdated = String(row.updated_at ?? "");
      if (remoteUpdated && (!maxServerUpdatedAt || remoteUpdated > maxServerUpdatedAt)) {
        maxServerUpdatedAt = remoteUpdated;
      }

      const local = await db.expenses.get(String(row.id));
      // Never overwrite pending local soft-delete or newer local version
      if (local) {
        if (local.is_deleted && local.sync_status === "pending") continue;
        if (
          local.sync_status === "pending" &&
          (local.version ?? 1) >= Number(row.version ?? 1)
        ) {
          continue;
        }
        if (local.updated_at >= remoteUpdated) continue;
      }

      const merged = fromRemoteExpense(row, local);
      await db.expenses.put(merged);
      pulled++;
    }

    if (typeof window !== "undefined" && maxServerUpdatedAt) {
      localStorage.setItem(LAST_SYNCED_KEY, maxServerUpdatedAt);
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
