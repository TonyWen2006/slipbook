"use client";

import { db, getLocalImageBlob } from "@/lib/db/dexie";
import {
  fromRemoteExpense,
  resolveSyncMerge,
  toRemoteExpense,
} from "@/lib/db/sync-mapper";
import { fetchAiEndpoint } from "@/lib/api-client";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { ReceiptExtractionResult } from "@/lib/types/expense";
import { getTodayISO } from "@/lib/types/expense";

const LAST_SYNCED_KEY = "rt_last_synced_at_v2";
const LAST_SYNCED_CURSOR_KEY = "rt_last_synced_cursor_v3";
const RECEIPT_BUCKET = "receipts";
const PULL_PAGE_SIZE = 500;

interface SyncCursor {
  updated_at: string;
  id: string;
}

function getSyncCursor(): SyncCursor | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(LAST_SYNCED_CURSOR_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SyncCursor;
      if (parsed?.updated_at && parsed?.id) return parsed;
    }
  } catch {
    // ignore
  }
  const legacyTs = localStorage.getItem(LAST_SYNCED_KEY);
  if (legacyTs) {
    return { updated_at: legacyTs, id: "00000000-0000-0000-0000-000000000000" };
  }
  return null;
}

function saveSyncCursor(cursor: SyncCursor): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(LAST_SYNCED_CURSOR_KEY, JSON.stringify(cursor));
  localStorage.setItem(LAST_SYNCED_KEY, cursor.updated_at);
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  conflicts: number;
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
    return { pushed: 0, pulled: 0, conflicts: 0, extractedOffline };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { pushed: 0, pulled: 0, conflicts: 0, extractedOffline };
  }

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { pushed: 0, pulled: 0, conflicts: 0, extractedOffline };
  }

  let pushed = 0;
  let pulled = 0;
  let conflicts = 0;

  try {
    // 1. Push local pending or local_only expenses
    const toPush = await db.expenses
      .filter((e) => e.sync_status === "pending" || e.sync_status === "local_only")
      .toArray();

    for (const exp of toPush) {
      if (exp.is_deleted) {
        // Soft-delete tombstone so other devices pull the deletion instead of resurrecting it
        const { error: delErr } = await supabase
          .from("expenses")
          .update({
            deleted_at: new Date().toISOString(),
            version: (exp.version ?? 1) + 1,
          })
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

    // 2. Pull remote changes incrementally with composite (updated_at, id) keyset pagination
    let cursor = getSyncCursor();
    let keepPaging = true;
    let pageGuard = 0;

    while (keepPaging && pageGuard < 40) {
      pageGuard++;
      let pullQuery = supabase
        .from("expenses")
        .select("*")
        .order("updated_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(PULL_PAGE_SIZE);

      if (cursor) {
        pullQuery = pullQuery.or(
          `updated_at.gt.${cursor.updated_at},and(updated_at.eq.${cursor.updated_at},id.gt.${cursor.id})`
        );
      }

      const { data: remoteRows, error: pullErr } = await pullQuery;
      if (pullErr) throw new Error(pullErr.message);

      const batch = remoteRows ?? [];
      for (const row of batch) {
        const remoteUpdated = String(row.updated_at ?? "");
        const remoteId = String(row.id ?? "");
        if (remoteUpdated && remoteId) {
          const nextEpoch = Date.parse(remoteUpdated) || 0;
          const curEpoch = cursor ? Date.parse(cursor.updated_at) || 0 : -1;
          if (
            !cursor ||
            nextEpoch > curEpoch ||
            (nextEpoch === curEpoch && remoteId > cursor.id)
          ) {
            cursor = { updated_at: remoteUpdated, id: remoteId };
          }
        }

        const local = await db.expenses.get(remoteId);
        const remoteExp = fromRemoteExpense(row, local);
        const remoteDeleted = Boolean(row.deleted_at);
        const decision = resolveSyncMerge(local, remoteExp, remoteDeleted);

        if (decision.action === "delete_local") {
          await db.expenses.delete(remoteId);
          pulled++;
        } else if (decision.action === "conflict" && local) {
          await db.sync_conflicts.put({
            id: `conflict-${local.id}`,
            expense_id: local.id,
            local_snapshot: local,
            remote_snapshot: remoteExp,
            reason: decision.reason,
            detected_at: new Date().toISOString(),
          });
          conflicts++;
        } else if (decision.action === "apply_remote") {
          await db.expenses.put(remoteExp);
          pulled++;
        }
      }

      if (cursor) {
        saveSyncCursor(cursor);
      }
      keepPaging = batch.length >= PULL_PAGE_SIZE;
    }

    return { pushed, pulled, conflicts, extractedOffline };
  } catch (err) {
    return {
      pushed,
      pulled,
      conflicts,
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
