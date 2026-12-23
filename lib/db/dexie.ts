"use client";

import Dexie, { type Table } from "dexie";
import type {
  BudgetRecord,
  Currency,
  DigestReport,
  Expense,
  ExpenseCategory,
  ExpenseInput,
} from "@/lib/types/expense";

export interface LocalReceiptImage {
  id: string;
  blob: Blob;
  mime_type: string;
  sha256: string;
  created_at: string;
}

export interface SyncQueueItem {
  id?: number;
  entity_type: "expense" | "offline_receipt";
  entity_id: string;
  action: "upsert" | "delete" | "extract_and_save";
  created_at: string;
  retries: number;
}

class ReceiptTrackerDB extends Dexie {
  expenses!: Table<Expense, string>;
  receipt_images!: Table<LocalReceiptImage, string>;
  sync_queue!: Table<SyncQueueItem, number>;
  budgets!: Table<BudgetRecord, string>;
  reports!: Table<DigestReport, string>;

  constructor() {
    super("ReceiptTrackerLocalDB");
    this.version(1).stores({
      expenses:
        "id, user_id, merchant_name, transaction_date, category, currency, sync_status, updated_at, image_hash, is_warranty, is_deleted",
      receipt_images: "id, sha256, created_at",
      sync_queue: "++id, entity_type, entity_id, action, created_at",
      budgets: "id, category, updated_at",
      reports: "id, period_type, created_at",
    });
  }
}

export const db = new ReceiptTrackerDB();

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) {
    return false;
  }
  try {
    const already = await navigator.storage.persisted();
    if (already) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function saveLocalImage(
  blob: Blob,
  sha256: string
): Promise<LocalReceiptImage> {
  const id = crypto.randomUUID();
  const record: LocalReceiptImage = {
    id,
    blob,
    mime_type: blob.type || "image/webp",
    sha256,
    created_at: new Date().toISOString(),
  };
  await db.receipt_images.put(record);
  return record;
}

export async function getLocalImageBlob(id: string): Promise<Blob | null> {
  const rec = await db.receipt_images.get(id);
  return rec?.blob ?? null;
}

export async function localCreateExpense(
  input: Omit<ExpenseInput, "receipt_image_path" | "local_image_id">,
  options?: {
    imageBlob?: Blob | null;
    imageHash?: string | null;
    userId?: string;
    cloudSyncEnabled?: boolean;
    pendingExtract?: boolean;
  }
): Promise<Expense> {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  let localImageId: string | null = null;

  if (options?.imageBlob) {
    const savedImg = await saveLocalImage(
      options.imageBlob,
      options.imageHash || ""
    );
    localImageId = savedImg.id;
  }

  const syncStatus = options?.pendingExtract
    ? "pending_extract"
    : options?.cloudSyncEnabled
      ? "pending"
      : "local_only";

  const expense: Expense = {
    id,
    user_id: options?.userId || "local",
    merchant_name: input.merchant_name,
    transaction_date: input.transaction_date,
    total_amount: input.total_amount,
    currency: input.currency,
    category: input.category,
    items: input.items,
    notes: input.notes,
    tags: input.tags,
    receipt_image_path: null,
    local_image_id: localImageId,
    image_hash: options?.imageHash ?? null,
    is_warranty: Boolean(input.is_warranty),
    warranty_months: input.warranty_months ?? (input.is_warranty ? 12 : 0),
    is_recurring: Boolean(input.is_recurring),
    status: input.status,
    sync_status: syncStatus,
    is_deleted: false,
    created_at: now,
    updated_at: now,
  };

  await db.transaction("rw", db.expenses, db.sync_queue, async () => {
    await db.expenses.put(expense);
    if (syncStatus === "pending" || syncStatus === "pending_extract") {
      await db.sync_queue.add({
        entity_type:
          syncStatus === "pending_extract" ? "offline_receipt" : "expense",
        entity_id: id,
        action:
          syncStatus === "pending_extract" ? "extract_and_save" : "upsert",
        created_at: now,
        retries: 0,
      });
    }
  });

  return expense;
}

export async function localCreateBatchExpenses(
  inputs: Omit<ExpenseInput, "receipt_image_path" | "local_image_id">[],
  options?: {
    imageBlob?: Blob | null;
    imageHash?: string | null;
    userId?: string;
    cloudSyncEnabled?: boolean;
  }
): Promise<Expense[]> {
  if (inputs.length === 0) return [];
  const now = new Date().toISOString();

  let localImageId: string | null = null;
  if (options?.imageBlob) {
    const savedImg = await saveLocalImage(
      options.imageBlob,
      options.imageHash || ""
    );
    localImageId = savedImg.id;
  }

  const syncStatus = options?.cloudSyncEnabled ? "pending" : "local_only";

  const records: Expense[] = inputs.map((input) => ({
    id: crypto.randomUUID(),
    user_id: options?.userId || "local",
    merchant_name: input.merchant_name,
    transaction_date: input.transaction_date,
    total_amount: input.total_amount,
    currency: input.currency,
    category: input.category,
    items: input.items,
    notes: input.notes,
    tags: input.tags,
    receipt_image_path: null,
    local_image_id: localImageId,
    image_hash: options?.imageHash ?? null,
    is_warranty: Boolean(input.is_warranty),
    warranty_months: input.warranty_months ?? (input.is_warranty ? 12 : 0),
    is_recurring: Boolean(input.is_recurring),
    status: input.status,
    sync_status: syncStatus,
    is_deleted: false,
    created_at: now,
    updated_at: now,
  }));

  await db.transaction("rw", db.expenses, db.sync_queue, async () => {
    await db.expenses.bulkPut(records);
    if (syncStatus === "pending") {
      await db.sync_queue.bulkAdd(
        records.map((r) => ({
          entity_type: "expense" as const,
          entity_id: r.id,
          action: "upsert" as const,
          created_at: now,
          retries: 0,
        }))
      );
    }
  });

  return records;
}

export async function localUpdateExpense(
  id: string,
  updates: Partial<ExpenseInput>,
  cloudSyncEnabled = false
): Promise<Expense | null> {
  const existing = await db.expenses.get(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const updated: Expense = {
    ...existing,
    ...updates,
    sync_status: cloudSyncEnabled ? "pending" : existing.sync_status,
    updated_at: now,
  };

  await db.transaction("rw", db.expenses, db.sync_queue, async () => {
    await db.expenses.put(updated);
    if (cloudSyncEnabled) {
      await db.sync_queue.add({
        entity_type: "expense",
        entity_id: id,
        action: "upsert",
        created_at: now,
        retries: 0,
      });
    }
  });

  return updated;
}

export async function localDeleteExpense(
  id: string,
  cloudSyncEnabled = false
): Promise<void> {
  const existing = await db.expenses.get(id);
  if (!existing) return;

  const now = new Date().toISOString();
  await db.transaction("rw", db.expenses, db.sync_queue, async () => {
    if (cloudSyncEnabled && existing.sync_status === "synced") {
      // Soft-delete locally so sync engine propagates deletion to Supabase
      await db.expenses.update(id, {
        is_deleted: true,
        sync_status: "pending",
        updated_at: now,
      });
      await db.sync_queue.add({
        entity_type: "expense",
        entity_id: id,
        action: "delete",
        created_at: now,
        retries: 0,
      });
    } else {
      await db.expenses.delete(id);
    }
  });
}

export async function localSaveBudget(
  category: "total" | ExpenseCategory,
  monthlyLimit: number,
  currency: Currency
): Promise<void> {
  if (monthlyLimit <= 0) {
    await db.budgets.delete(category);
    return;
  }
  await db.budgets.put({
    id: category,
    category,
    monthly_limit: Number(monthlyLimit.toFixed(2)),
    currency,
    updated_at: new Date().toISOString(),
  });
}

export async function localClearAllData(): Promise<void> {
  await db.delete();
  await db.open();
}
