"use client";

import { db, getLocalImageBlob } from "@/lib/db/dexie";
import {
  canPushAgainstRemote,
  fromRemoteExpense,
  resolveSyncMerge,
  toRemoteExpense,
} from "@/lib/db/sync-mapper";
import { fetchAiEndpoint } from "@/lib/api-client";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import { resolveStatementAccount, resolveTransferAccounts } from "@/lib/statement-flow";
import { extractedType, incomeCategoryId } from "@/lib/income";
import type { Expense, ReceiptExtractionResult } from "@/lib/types/expense";
import { getTodayISO } from "@/lib/types/expense";
import { createFxSnapshot } from "@/lib/ledger-money";
import { getCachedExchangeRates, getPrimaryCurrency } from "@/lib/exchange-rates";

const LAST_SYNCED_KEY = "rt_last_synced_at_v2";
const LAST_SYNCED_CURSOR_KEY = "rt_last_synced_cursor_v3";
const RECEIPT_BUCKET = "receipts";
const PULL_PAGE_SIZE = 500;

interface SyncCursor {
  updated_at: string;
  id: string;
}

function getSyncCursor(userId: string): SyncCursor | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(`${LAST_SYNCED_CURSOR_KEY}:${userId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as SyncCursor;
      if (parsed?.updated_at && parsed?.id) return parsed;
    }
  } catch {
    // ignore
  }

  return null;
}

function saveSyncCursor(userId: string, cursor: SyncCursor): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(`${LAST_SYNCED_CURSOR_KEY}:${userId}`, JSON.stringify(cursor));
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

export async function processOfflineExtractions(userId = "local", ledgerId = "local-default"): Promise<number> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return 0;

  const pending = await db.expenses
    .where("sync_status")
    .equals("pending_extract")
    .filter((e) => (e.ledger_id ?? "local-default") === ledgerId && (e.user_id === "local" || e.user_id === userId))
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

      const accounts=await db.accounts.toArray();
      const statementId=resolveStatementAccount(list,accounts);
      const cached = getCachedExchangeRates();
      const now = new Date().toISOString();
      // The original receipt remains shared by all extracted rows. Recheck inside
      // the transaction so a second tab/retry cannot duplicate confirmed results.
      const created = await db.transaction("rw", db.expenses, db.sync_queue, async () => {
        const current = await db.expenses.get(exp.id);
        if (!current || current.sync_status !== "pending_extract") return 0;
        const rows = list.map((item, index) => ({
          ...current,
          id: index === 0 ? current.id : crypto.randomUUID(),
          type: extractedType(item),
          ...(extractedType(item)==="transfer"?resolveTransferAccounts(statementId,item.statement_direction??"unknown"):(statementId?{account_id:statementId}:{})),
          merchant_name: item.merchant_name || current.merchant_name,
          transaction_date: item.date || current.transaction_date || getTodayISO(),
          total_amount: item.total_amount,
          currency: item.currency,
          ...createFxSnapshot(item.total_amount, item.currency, getPrimaryCurrency(), cached.rates, cached.date),
          category: item.category,
          category_id: extractedType(item)==="income" ? incomeCategoryId(item.income_category) : `cat-${item.category}`,
          items: item.items,
          is_warranty: Boolean(item.is_warranty),
          warranty_months: item.warranty_months || 0,
          status: "draft" as const,
          sync_status: "local_only" as const,
          tags: [...new Set([...current.tags.filter((tag) => tag !== "offline-pending"), "offline-reviewed", ...(item.confidence !== "high" || item.uncertain_fields.length ? ["low-confidence"] : []), ...(item.uncertain_fields.includes("type")?["type-uncertain"]:[])])],
          created_at: index === 0 ? current.created_at : now,
          updated_at: now,
        }));
        await db.expenses.bulkPut(rows);
        await db.sync_queue.where("entity_id").equals(current.id).delete();
        return rows.length;
      });
      count += created;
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
let syncInFlight: Promise<SyncResult> | null = null;
export function syncWithSupabase(): Promise<SyncResult> {
  if (!syncInFlight) syncInFlight = performSync().finally(() => { syncInFlight = null; });
  return syncInFlight;
}

async function performSync(): Promise<SyncResult> {
  let extractedOffline = 0;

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

  extractedOffline = await processOfflineExtractions(user.id);
  let pushed = 0;
  let pulled = 0;
  let conflicts = 0;

  try {
    const recordConflict = async (local: Expense, remote: Expense, reason: string) => {
      await db.sync_conflicts.put({ id: `conflict-${local.id}`, expense_id: local.id,
        local_snapshot: local, remote_snapshot: remote, reason, detected_at: new Date().toISOString() });
      conflicts++;
    };
    // Check server state BEFORE any mutation. Conditional version + timestamp
    // update prevents races with another device between read and write.
    const toPush = await db.expenses.filter((e) =>
      (e.ledger_id ?? "local-default") !== "sandbox" &&
      (e.user_id === user.id || e.user_id === "local") &&
      (e.sync_status === "pending" || e.sync_status === "local_only") &&
      e.status === "confirmed"
    ).toArray();
    for (const exp of toPush) {
      if (await db.sync_conflicts.get(`conflict-${exp.id}`)) continue;
      const { data: remoteRow, error: readError } = await supabase.from("expenses").select("*").eq("id", exp.id).eq("user_id", user.id).maybeSingle();
      if (readError) throw new Error(readError.message);
      if (remoteRow) {
        const remote = fromRemoteExpense(remoteRow, exp);
        if (!canPushAgainstRemote(exp, remote)) {
          await recordConflict(exp, remote, "Server changed or local base version is unknown");
          continue;
        }
      }
      if (exp.is_deleted && !remoteRow) {
        await db.transaction("rw", db.expenses, db.sync_queue, async () => {
          await db.expenses.delete(exp.id); await db.sync_queue.where("entity_id").equals(exp.id).delete();
        });
        pushed++; continue;
      }
      let remoteImagePath = exp.receipt_image_path;
      if (!exp.is_deleted && !remoteImagePath && exp.local_image_id) {
        const blob = await getLocalImageBlob(exp.local_image_id);
        if (!blob) throw new Error("Receipt image unavailable; transaction remains pending.");
        const ym = (exp.transaction_date || getTodayISO()).slice(0, 7);
        const ext = blob.type.includes("jpeg") ? "jpg" : "webp";
        const candidatePath = `${user.id}/${ym}/${exp.id}.${ext}`;
        const { error: upErr } = await supabase.storage.from(RECEIPT_BUCKET).upload(candidatePath, blob, { contentType: blob.type || "image/webp", upsert: true });
        if (upErr) throw new Error(upErr.message);
        remoteImagePath = candidatePath;
      }
      const payload = toRemoteExpense(exp, user.id, remoteImagePath);
      const result = remoteRow
        ? await supabase.from("expenses").update({ ...payload, version: Math.max(payload.version, Number(remoteRow.version) + 1) }).eq("id", exp.id).eq("user_id", user.id).eq("version", remoteRow.version).eq("updated_at", remoteRow.updated_at).select("*").maybeSingle()
        : await supabase.from("expenses").insert(payload).select("*").single();
      if (result.error) throw new Error(result.error.message);
      if (!result.data) throw new Error("Concurrent server update detected; retry to review conflict.");
      const saved = fromRemoteExpense(result.data, exp);
      await db.transaction("rw", db.expenses, db.sync_queue, async () => {
        const current = await db.expenses.get(exp.id);
        // Preserve a local edit made while the network request was running.
        if (!current || current.version !== exp.version || current.updated_at !== exp.updated_at) return;
        if (exp.is_deleted) await db.expenses.delete(exp.id);
        else await db.expenses.put({ ...saved, user_id: user.id, local_image_id: exp.local_image_id });
        await db.sync_queue.where("entity_id").equals(exp.id).delete();
      });
      pushed++;
    }

    // 2. Pull remote changes incrementally with composite (updated_at, id) keyset pagination
    let cursor = getSyncCursor(user.id);
    let keepPaging = true;
    let pageGuard = 0;

    while (keepPaging && pageGuard < 40) {
      pageGuard++;
      let pullQuery = supabase
        .from("expenses")
        .select("*")
        .eq("user_id", user.id)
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
        if (row.ledger_id === "sandbox" || (local && local.user_id !== user.id && local.user_id !== "local")) continue;
        const remoteExp = fromRemoteExpense(row, local);
        if (local && await db.sync_conflicts.get(`conflict-${local.id}`)) continue;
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
        saveSyncCursor(user.id, cursor);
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
