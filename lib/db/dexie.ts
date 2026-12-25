"use client";

import { attachReceiptMetadata, canAttachReceipt } from "@/lib/receipt-evidence";
import { INCOME_CATEGORIES, normalizeCategoryId, validateConfirmedTransfer } from "@/lib/income";
import Dexie, { type Table } from "dexie";
import type { MetaBase, MetaConflict } from "@/lib/db/meta-model";
import { allocateAmount, createFxSnapshot } from "@/lib/ledger-money";
import { getCachedExchangeRates, getPrimaryCurrency } from "@/lib/exchange-rates";
import type {
  Account,
  BudgetRecord,
  CategoryRecord,
  Currency,
  DigestReport,
  Expense,
  ExpenseCategory,
  ExpenseInput,
  ExpenseItem,
  ExtractionCacheEntry,
  MonthlyClosure,
  RuleRecord,
  StatementTxn,
  SyncConflict,
} from "@/lib/types/expense";
import { CATEGORY_COLORS } from "@/lib/types/expense";

export interface LocalReceiptImage {
  id: string;
  blob: Blob;
  thumbnail_blob?: Blob;
  mime_type: string;
  sha256: string;
  size_bytes?: number;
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

export const DEFAULT_ACCOUNTS: Omit<Account, "created_at">[] = [
  { id: "acc-octopus", ledger_id: "local-default", name: "八达通 Octopus", type: "ewallet", currency: "HKD", opening_balance: 0, archived: false },
  { id: "acc-cash", ledger_id: "local-default", name: "现金 Cash", type: "cash", currency: "HKD", opening_balance: 0, archived: false },
  { id: "acc-bank", ledger_id: "local-default", name: "银行卡 Bank", type: "bank", currency: "HKD", opening_balance: 0, archived: false },
  { id: "acc-credit", ledger_id: "local-default", name: "信用卡 Credit", type: "credit", currency: "HKD", opening_balance: 0, archived: false },
  { id: "acc-alipay", ledger_id: "local-default", name: "支付宝 Alipay", type: "ewallet", currency: "CNY", opening_balance: 0, archived: false },
  { id: "acc-wechat", ledger_id: "local-default", name: "微信支付 WeChat", type: "ewallet", currency: "CNY", opening_balance: 0, archived: false },
];

export const BUILTIN_CATEGORIES: CategoryRecord[] = [
  // Top-level
  { id: "cat-food", ledger_id: "local-default", parent_id: null, key: "food", name: "餐饮", name_en: "Food & Drink", kind: "expense", color: CATEGORY_COLORS.food, is_builtin: true },
  { id: "cat-food-coffee", ledger_id: "local-default", parent_id: "cat-food", key: "food", name: "咖啡饮品", name_en: "Coffee & Drinks", kind: "expense", color: CATEGORY_COLORS.food, is_builtin: true },
  { id: "cat-food-takeout", ledger_id: "local-default", parent_id: "cat-food", key: "food", name: "外卖快餐", name_en: "Takeout", kind: "expense", color: CATEGORY_COLORS.food, is_builtin: true },
  { id: "cat-food-dining", ledger_id: "local-default", parent_id: "cat-food", key: "food", name: "聚餐正餐", name_en: "Dining Out", kind: "expense", color: CATEGORY_COLORS.food, is_builtin: true },

  { id: "cat-shopping", ledger_id: "local-default", parent_id: null, key: "shopping", name: "购物", name_en: "Shopping", kind: "expense", color: CATEGORY_COLORS.shopping, is_builtin: true },
  { id: "cat-shopping-grocery", ledger_id: "local-default", parent_id: "cat-shopping", key: "shopping", name: "超市日用", name_en: "Groceries", kind: "expense", color: CATEGORY_COLORS.shopping, is_builtin: true },
  { id: "cat-shopping-tech", ledger_id: "local-default", parent_id: "cat-shopping", key: "shopping", name: "数码电子", name_en: "Electronics", kind: "expense", color: CATEGORY_COLORS.shopping, is_builtin: true },

  { id: "cat-transport", ledger_id: "local-default", parent_id: null, key: "transport", name: "交通", name_en: "Transport", kind: "expense", color: CATEGORY_COLORS.transport, is_builtin: true },
  { id: "cat-transport-transit", ledger_id: "local-default", parent_id: "cat-transport", key: "transport", name: "地铁巴士", name_en: "Transit", kind: "expense", color: CATEGORY_COLORS.transport, is_builtin: true },
  { id: "cat-transport-taxi", ledger_id: "local-default", parent_id: "cat-transport", key: "transport", name: "打车", name_en: "Taxi / Ride", kind: "expense", color: CATEGORY_COLORS.transport, is_builtin: true },

  { id: "cat-utilities", ledger_id: "local-default", parent_id: null, key: "utilities", name: "水电通讯", name_en: "Utilities", kind: "expense", color: CATEGORY_COLORS.utilities, is_builtin: true },
  { id: "cat-entertainment", ledger_id: "local-default", parent_id: null, key: "entertainment", name: "娱乐", name_en: "Entertainment", kind: "expense", color: CATEGORY_COLORS.entertainment, is_builtin: true },
  { id: "cat-housing", ledger_id: "local-default", parent_id: null, key: "housing", name: "住房", name_en: "Housing", kind: "expense", color: CATEGORY_COLORS.housing, is_builtin: true },
  { id: "cat-health", ledger_id: "local-default", parent_id: null, key: "health", name: "医疗健康", name_en: "Health", kind: "expense", color: CATEGORY_COLORS.health, is_builtin: true },
  { id: "cat-other", ledger_id: "local-default", parent_id: null, key: "other", name: "其他", name_en: "Other", kind: "expense", color: CATEGORY_COLORS.other, is_builtin: true },
];

class ReceiptTrackerDB extends Dexie {
  expenses!: Table<Expense, string>;
  receipt_images!: Table<LocalReceiptImage, string>;
  sync_queue!: Table<SyncQueueItem, number>;
  budgets!: Table<BudgetRecord, string>;
  reports!: Table<DigestReport, string>;
  accounts!: Table<Account, string>;
  categories!: Table<CategoryRecord, string>;
  statement_txns!: Table<StatementTxn, string>;
  rules!: Table<RuleRecord, string>;
  extraction_cache!: Table<ExtractionCacheEntry, string>;
  monthly_closures!: Table<MonthlyClosure, string>;
  sync_conflicts!: Table<SyncConflict, string>;
  sync_meta_base!: Table<MetaBase, string>;
  sync_meta_conflicts!: Table<MetaConflict, string>;
  sync_state!: Table<{key:string;value:string},string>;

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

    // Version 2: Real Ledger (accounts, 2-level categories, reconciliation, rules, AI cache, *tags, perceptual_hash)
    this.version(2)
      .stores({
        expenses:
          "id, ledger_id, user_id, account_id, type, merchant_name, transaction_date, category, category_id, currency, sync_status, updated_at, image_hash, perceptual_hash, is_warranty, is_deleted, parent_id, import_batch_id, *tags, [ledger_id+transaction_date], [account_id+transaction_date]",
        receipt_images: "id, sha256, created_at",
        sync_queue: "++id, entity_type, entity_id, action, created_at",
        budgets: "id, category, updated_at",
        reports: "id, period_type, created_at",
        accounts: "id, ledger_id, type, archived",
        categories: "id, ledger_id, parent_id, key, kind",
        statement_txns:
          "id, ledger_id, account_id, txn_time, external_id, match_status, import_batch_id",
        rules: "id, priority, enabled",
        extraction_cache: "key, prompt_version, created_at",
      })
      .upgrade(async (tx) => {
        await tx
          .table("expenses")
          .toCollection()
          .modify((e: Record<string, unknown>) => {
            if (!e.type) e.type = "expense";
            if (!e.ledger_id) e.ledger_id = "local-default";
            if (!e.account_id) e.account_id = "acc-octopus";
            if (!e.match_status) e.match_status = "unmatched";
            if (!e.version) e.version = 1;
            if (typeof e.category === "string" && !e.category_id) {
              e.category_id = `cat-${e.category}`;
            }
          });
      });

    // Version 3: Monthly Close snapshots + Sync Conflict review queue
    this.version(3).stores({
      expenses:
        "id, ledger_id, user_id, account_id, type, merchant_name, transaction_date, category, category_id, currency, sync_status, updated_at, image_hash, perceptual_hash, is_warranty, is_deleted, parent_id, import_batch_id, *tags, [ledger_id+transaction_date], [account_id+transaction_date]",
      receipt_images: "id, sha256, created_at",
      sync_queue: "++id, entity_type, entity_id, action, created_at",
      budgets: "id, category, updated_at",
      reports: "id, period_type, created_at",
      accounts: "id, ledger_id, type, archived",
      categories: "id, ledger_id, parent_id, key, kind",
      statement_txns:
        "id, ledger_id, account_id, txn_time, external_id, match_status, import_batch_id",
      rules: "id, priority, enabled",
      extraction_cache: "key, prompt_version, created_at",
      monthly_closures: "month, closed_at",
      sync_conflicts: "id, expense_id, detected_at",
    });
    this.version(4).stores({sync_meta_base:"key, owner_id, kind",sync_meta_conflicts:"key, owner_id, kind",sync_state:"key"});
  }
}

export const db = new ReceiptTrackerDB();

/**
 * Seeds default HK-first accounts and 2-level categories once on startup.
 */
export async function ensureSeedData(): Promise<void> {
  const accCount = await db.accounts.count();
  if (accCount === 0 && !(await db.sync_meta_base.where("kind").equals("accounts").count())) {
    const now = new Date().toISOString();
    await db.accounts.bulkPut(
      DEFAULT_ACCOUNTS.map((a) => ({ ...a, created_at: now }))
    );
  }

  const catCount = await db.categories.count();
  if (catCount === 0 && !(await db.sync_meta_base.where("kind").equals("categories").count())) {
    await db.categories.bulkPut(BUILTIN_CATEGORIES);
  }
  const missingIncome = await db.categories.bulkGet(INCOME_CATEGORIES.map(c=>c.id));
  const deletedIncome=new Set((await db.sync_meta_base.where("kind").equals("categories").filter(b=>b.payload===null).toArray()).map(b=>b.record_id));
  const missing = INCOME_CATEGORIES.filter((c, i)=>!missingIncome[i]&&!deletedIncome.has(c.id));
  if (missing.length) await db.categories.bulkPut(missing);
}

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

export async function getStorageEstimate(): Promise<{
  usageMB: number;
  quotaMB: number;
} | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
    return null;
  }
  try {
    const est = await navigator.storage.estimate();
    return {
      usageMB: Number(((est.usage ?? 0) / (1024 * 1024)).toFixed(1)),
      quotaMB: Number(((est.quota ?? 0) / (1024 * 1024)).toFixed(0)),
    };
  } catch {
    return null;
  }
}

export async function saveLocalImage(
  blob: Blob,
  sha256: string,
  thumbnailBlob?: Blob
): Promise<LocalReceiptImage> {
  const id = crypto.randomUUID();
  const record: LocalReceiptImage = {
    id,
    blob,
    thumbnail_blob: thumbnailBlob,
    mime_type: blob.type || "image/webp",
    sha256,
    size_bytes: blob.size + (thumbnailBlob?.size ?? 0),
    created_at: new Date().toISOString(),
  };
  await db.receipt_images.put(record);
  return record;
}

/** Attach proof and modify the existing expense in one IndexedDB transaction. */
export async function localAttachReceipt(
  id: string,
  ownerId: string,
  ledgerId: string,
  image: { blob: Blob; thumbnailBlob: Blob; sha256: string; perceptualHash: string },
  cloudSyncEnabled: boolean,
): Promise<Expense> {
  return db.transaction("rw", db.expenses, db.receipt_images, db.sync_queue, async () => {
    const existing = await db.expenses.get(id);
    if (!existing || (existing.user_id !== "local" && existing.user_id !== ownerId) ||
        (existing.ledger_id ?? "local-default") !== ledgerId || !canAttachReceipt(existing)) {
      throw new Error("Receipt already exists or expense is unavailable");
    }
    const saved = await saveLocalImage(image.blob, image.sha256, image.thumbnailBlob);
    const updated = attachReceiptMetadata(existing, saved.id, image.sha256, image.perceptualHash,
      new Date().toISOString(), cloudSyncEnabled);
    await db.expenses.put(updated);
    if (updated.sync_status === "pending") {
      await db.sync_queue.add({ entity_type: "expense", entity_id: id, action: "upsert",
        created_at: updated.updated_at, retries: 0 });
    }
    return updated;
  });
}

export async function getLocalImageBlob(
  id: string,
  preferThumbnail = false
): Promise<Blob | null> {
  const rec = await db.receipt_images.get(id);
  if (!rec) return null;
  if (preferThumbnail && rec.thumbnail_blob) return rec.thumbnail_blob;
  return rec.blob ?? null;
}

/**
 * Deletes orphaned image blobs not referenced by any active expense.
 */
export async function cleanupOrphanImages(): Promise<number> {
  return db.transaction("rw",db.expenses,db.receipt_images,db.sync_conflicts,async()=>{
  const allExpenses = await db.expenses.toArray();
  const usedIds = new Set(
    allExpenses.map((e) => e.local_image_id).filter(Boolean) as string[]
  );
  const conflicts=await db.sync_conflicts.toArray();
  for(const conflict of conflicts)for(const snapshot of [conflict.local_snapshot,conflict.remote_snapshot])if(snapshot.local_image_id)usedIds.add(snapshot.local_image_id);
  const allImages = await db.receipt_images.toArray();
  const orphanIds = allImages
    .filter((img) => !usedIds.has(img.id))
    .map((img) => img.id);

  if (orphanIds.length > 0) {
    await db.receipt_images.bulkDelete(orphanIds);
  }
  return orphanIds.length;
  });
}

function currentFxSnapshot(amount: number, currency: Currency) {
  const cached = getCachedExchangeRates();
  return createFxSnapshot(amount, currency, getPrimaryCurrency(), cached.rates, cached.date);
}

/** Never replace an already-synced or linked receipt with unrelated rows. */
export async function localSplitExpense(id: string, groups: {category: ExpenseCategory; items: ExpenseItem[]}[], owner: string, cloudSyncEnabled: boolean): Promise<void> {
  if (cloudSyncEnabled) throw new Error("Category split is currently available for local-only records.");
  await db.transaction("rw", db.expenses, db.statement_txns, async () => {
    const original = await db.expenses.get(id);
    if (!original || original.is_deleted || original.status !== "confirmed" || (original.type ?? "expense") !== "expense" ||
      original.sync_status !== "local_only" || original.sync_base_version !== undefined || original.receipt_image_path ||
      (original.user_id !== owner && original.user_id !== "local") || original.match_status === "matched")
      throw new Error("This record cannot safely be split.");
    const linked = await db.statement_txns.filter(t => t.matched_expense_id === id || (t.matched_expense_ids ?? []).includes(id)).count();
    const refunds = await db.expenses.filter(e => e.parent_id === id && !e.is_deleted).count();
    if (linked || refunds || groups.length < 2) throw new Error("Remove linked transactions before splitting.");
    if (JSON.stringify(groups.flatMap(g => g.items).map(i => JSON.stringify(i)).sort()) !== JSON.stringify(original.items.map(i => JSON.stringify(i)).sort())) throw new Error("Receipt items changed; reopen the receipt.");
    const weights = groups.map(g => g.items.reduce((sum, item) => sum + item.total_price, 0));
    const totals = allocateAmount(original.total_amount, weights);
    const bases = original.base_amount !== undefined ? allocateAmount(original.base_amount, weights) : [];
    const now = new Date().toISOString();
    await db.expenses.bulkAdd(groups.map((group, i) => ({
      ...original, id: crypto.randomUUID(), category: group.category, category_id: 'cat-' + group.category,
      subcategory_id: null, items: group.items, total_amount: totals[i], base_amount: bases[i],
      notes: [original.notes, "Split from " + id].filter(Boolean).join("\n"), version: 1, created_at: now, updated_at: now,
    })));
    await db.expenses.delete(id);
  });
}

export async function localCreateExpense(
  input: Omit<ExpenseInput, "receipt_image_path" | "local_image_id">,
  options?: {
    imageBlob?: Blob | null;
    thumbnailBlob?: Blob | null;
    imageHash?: string | null;
    perceptualHash?: string | null;
    userId?: string;
    cloudSyncEnabled?: boolean;
    pendingExtract?: boolean;
  }
): Promise<Expense> {
  validateConfirmedTransfer(input);
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  const syncAllowed = options?.cloudSyncEnabled && input.ledger_id !== "sandbox";
  const syncStatus = options?.pendingExtract
    ? "pending_extract"
    : syncAllowed
      ? "pending"
      : "local_only";

  const expense: Expense = {
    id,
    ledger_id: input.ledger_id || "local-default",
    user_id: options?.userId || "local",
    type: input.type || "expense",
    account_id: input.account_id || "acc-octopus",
    to_account_id: input.to_account_id ?? null,
    parent_id: input.parent_id ?? null,
    merchant_name: input.merchant_name,
    transaction_date: input.transaction_date,
    total_amount: input.total_amount,
    currency: input.currency,
    ...currentFxSnapshot(input.total_amount, input.currency),
    category: input.category,
    category_id: normalizeCategoryId(input.type, input.category, input.category_id),
    subcategory_id: input.subcategory_id ?? null,
    items: input.items,
    notes: input.notes,
    tags: input.tags,
    receipt_image_path: null,
    local_image_id: null,
    image_hash: options?.imageHash ?? null,
    perceptual_hash: options?.perceptualHash ?? null,
    match_status: input.match_status || "unmatched",
    import_batch_id: input.import_batch_id ?? null,
    is_warranty: Boolean(input.is_warranty),
    warranty_months: input.warranty_months ?? 0,
    is_recurring: Boolean(input.is_recurring),
    status: input.status,
    sync_status: syncStatus,
    is_deleted: false,
    version: 1,
    created_at: now,
    updated_at: now,
  };

  await db.transaction("rw", db.expenses, db.sync_queue, db.receipt_images, async () => {
    if (expense.type === "refund" && expense.parent_id) {
      const parent = await db.expenses.get(expense.parent_id);
      if (!parent || parent.is_deleted || parent.status !== "confirmed" || (parent.type ?? "expense") !== "expense" ||
        parent.currency !== expense.currency || (parent.ledger_id || "local-default") !== expense.ledger_id ||
        (parent.user_id !== expense.user_id && parent.user_id !== "local") ||
        (parent.account_id || "acc-octopus") !== expense.account_id) throw new Error("Invalid refund source");
      const refunded = (await db.expenses.filter(e => e.parent_id === parent.id && e.type === "refund" && !e.is_deleted && e.status === "confirmed").toArray()).reduce((sum, e) => sum + Math.round(e.total_amount * 100), 0);
      if (Math.round(expense.total_amount * 100) <= 0 || refunded + Math.round(expense.total_amount * 100) > Math.round(parent.total_amount * 100)) throw new Error("Refund exceeds the remaining original expense");
    }
    // Evidence and its ledger row must commit or roll back together.
    if (options?.imageBlob) expense.local_image_id = (await saveLocalImage(options.imageBlob, options.imageHash || "", options.thumbnailBlob ?? undefined)).id;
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
    thumbnailBlob?: Blob | null;
    imageHash?: string | null;
    perceptualHash?: string | null;
    userId?: string;
    cloudSyncEnabled?: boolean;
  }
): Promise<Expense[]> {
  if (inputs.length === 0) return [];
  inputs.forEach(validateConfirmedTransfer);
  const now = new Date().toISOString();

  const syncStatus = options?.cloudSyncEnabled && inputs.every((input) => input.ledger_id !== "sandbox") ? "pending" : "local_only";

  const records: Expense[] = inputs.map((input) => ({
    id: crypto.randomUUID(),
    ledger_id: input.ledger_id || "local-default",
    user_id: options?.userId || "local",
    type: input.type || "expense",
    account_id: input.account_id || "acc-octopus",
    to_account_id: input.to_account_id ?? null,
    parent_id: input.parent_id ?? null,
    merchant_name: input.merchant_name,
    transaction_date: input.transaction_date,
    total_amount: input.total_amount,
    currency: input.currency,
    ...currentFxSnapshot(input.total_amount, input.currency),
    category: input.category,
    category_id: normalizeCategoryId(input.type, input.category, input.category_id),
    subcategory_id: input.subcategory_id ?? null,
    items: input.items,
    notes: input.notes,
    tags: input.tags,
    receipt_image_path: null,
    local_image_id: null,
    image_hash: options?.imageHash ?? null,
    perceptual_hash: options?.perceptualHash ?? null,
    match_status: input.match_status || "unmatched",
    import_batch_id: input.import_batch_id ?? null,
    is_warranty: Boolean(input.is_warranty),
    warranty_months: input.warranty_months ?? 0,
    is_recurring: Boolean(input.is_recurring),
    status: input.status,
    sync_status: syncStatus,
    is_deleted: false,
    version: 1,
    created_at: now,
    updated_at: now,
  }));

  await db.transaction("rw", db.expenses, db.sync_queue, db.receipt_images, async () => {
    if (options?.imageBlob) {
      const saved = await saveLocalImage(options.imageBlob, options.imageHash || "", options.thumbnailBlob ?? undefined);
      for (const record of records) record.local_image_id = saved.id;
    }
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
  return db.transaction("rw",db.expenses,db.sync_queue,async()=>{
  const existing = await db.expenses.get(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const amount = updates.total_amount ?? existing.total_amount;
  const currency = updates.currency ?? existing.currency;
  const changed = amount !== existing.total_amount || currency !== existing.currency;
  const fx = changed ? currentFxSnapshot(amount, currency) : { base_currency: existing.base_currency, base_amount: existing.base_amount, fx_rate: existing.fx_rate, fx_rate_date: existing.fx_rate_date };
  validateConfirmedTransfer({...existing,...updates});
  const updated: Expense = {
    ...existing,
    ...updates,
    ...fx,
    category_id: normalizeCategoryId(updates.type ?? existing.type, updates.category ?? existing.category,
      updates.category_id ?? (updates.category && updates.category !== existing.category ? undefined : existing.category_id)),
    version: (existing.version ?? 1) + 1,
    sync_status: existing.sync_status === "pending_extract" && updates.status !== "confirmed" ? "pending_extract" : (cloudSyncEnabled || existing.sync_base_version !== undefined || existing.sync_status === "synced" || existing.sync_status === "pending" ? "pending" : "local_only"),
    updated_at: now,
  };

    await db.expenses.put(updated);
    if (updated.sync_status==="pending") {
      await db.sync_queue.add({
        entity_type: "expense",
        entity_id: id,
        action: "upsert",
        created_at: now,
        retries: 0,
      });
    }
  return updated;
  });
}

export async function localDeleteExpense(
  id: string,
  cloudSyncEnabled = false
): Promise<void> {
  const now = new Date().toISOString();
  await db.transaction(
    "rw",
    db.expenses,
    db.receipt_images,
    db.sync_queue,
    async () => {
      const existing=await db.expenses.get(id);if(!existing)return;
      // Always write a soft-delete tombstone if this record was ever synced to cloud,
      // even if cloudSyncEnabled is temporarily turned off (prevents resurrection on re-enable).
      if (existing.sync_base_version !== undefined || existing.sync_status === "synced" || existing.sync_status === "pending" || (cloudSyncEnabled && existing.ledger_id !== "sandbox")) {
        await db.expenses.update(id, {
          is_deleted: true,
          sync_status: "pending",
          version: (existing.version ?? 1) + 1,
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
        // Cascade delete image if no other expense references it
        if (existing.local_image_id) {
          const refs = await db.expenses
            .filter((e) => e.local_image_id === existing.local_image_id)
            .count();
          if (refs === 0) {
            await db.receipt_images.delete(existing.local_image_id);
          }
        }
      }
    }
  );
}

export async function localSaveBudget(
  category: "total" | ExpenseCategory,
  monthlyLimit: number,
  currency: Currency,
  rollover = false
): Promise<void> {
  if (!Number.isFinite(monthlyLimit) || monthlyLimit < 0) throw new Error("Invalid budget limit");
  if (monthlyLimit === 0) {
    await db.budgets.delete(category);
    return;
  }
  await db.budgets.put({
    id: category,
    category,
    monthly_limit: Number(monthlyLimit.toFixed(2)),
    currency,
    rollover,
    updated_at: new Date().toISOString(),
  });
}

export async function localClearAllData(): Promise<void> {
  // Avoid deleting the IndexedDB database itself: another open tab can block
  // deletion or retain a closed connection. Clear and reseed atomically instead.
  await db.transaction("rw", db.tables, async () => {
    await Promise.all(db.tables.map(table => table.clear()));
    await ensureSeedData();
  });
  if(typeof window!=="undefined"){for(const key of Object.keys(localStorage))if(key.startsWith("rt_last_synced_at_v4:"))localStorage.removeItem(key);}
}
