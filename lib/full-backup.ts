"use client";

import JSZip from "jszip";
import { z } from "zod";
import { db, ensureSeedData, type LocalReceiptImage } from "@/lib/db/dexie";
import { downloadBlob } from "@/lib/export-utils";
import type {
  Account,
  BudgetRecord,
  CategoryRecord,
  Expense,
  MonthlyClosure,
  RuleRecord,
  StatementTxn,
} from "@/lib/types/expense";

export const FULL_BACKUP_SCHEMA_VERSION = 2;
const MAX_ZIP_ENTRIES = 5000;
const MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024; // 250 MB safety cap against ZIP bombs

export interface BackupImageEntry {
  id: string;
  sha256: string;
  mime_type: string;
  file: string;
  thumbnail_file?: string;
  created_at: string;
}

export interface FullBackupManifest {
  app: "Slipbook";
  schema_version: number;
  hash_algo: "sha256";
  exported_at: string;
  data_sha256: string;
  counts: {
    expenses: number;
    images: number;
    accounts: number;
    categories: number;
    rules: number;
    budgets: number;
    statement_txns: number;
    monthly_closures: number;
  };
  images: BackupImageEntry[];
}

export interface FullBackupDataPayload {
  expenses: Expense[];
  accounts: Account[];
  categories: CategoryRecord[];
  rules: RuleRecord[];
  budgets: BudgetRecord[];
  statement_txns: StatementTxn[];
  monthly_closures: MonthlyClosure[];
  settings: {
    primaryCurrency?: string | null;
    lang?: string | null;
  };
}

export interface InspectedArchive {
  manifest: FullBackupManifest;
  data: FullBackupDataPayload;
  zip: JSZip;
  checksumValid: boolean;
  invalidRowsSkipped: number;
}

export interface RestoreSummary {
  mode: "merge" | "replace";
  expensesRestored: number;
  imagesRestored: number;
  imagesDeduplicated: number;
  accountsRestored: number;
  rulesRestored: number;
  invalidRowsSkipped: number;
}

// Strict structural validators for untrusted backup JSON
const BackupExpenseSchema = z
  .object({
    id: z.string().min(1),
    merchant_name: z.string(),
    transaction_date: z.string().min(4),
    total_amount: z.coerce.number().finite().min(0),
    currency: z.string().min(2),
    category: z.string().min(1),
  })
  .passthrough();

const BackupDataSchema = z.object({
  expenses: z.array(z.unknown()).default([]),
  accounts: z.array(z.record(z.string(), z.unknown())).default([]),
  categories: z.array(z.record(z.string(), z.unknown())).default([]),
  rules: z.array(z.record(z.string(), z.unknown())).default([]),
  budgets: z.array(z.record(z.string(), z.unknown())).default([]),
  statement_txns: z.array(z.record(z.string(), z.unknown())).default([]),
  monthly_closures: z.array(z.record(z.string(), z.unknown())).default([]),
  settings: z
    .object({
      primaryCurrency: z.string().nullable().optional(),
      lang: z.string().nullable().optional(),
    })
    .default({}),
});

/**
 * Computes genuine SHA-256 hex digest using Web Crypto API.
 * Fails closed instead of silently downgrading to a weak hash.
 */
export async function sha256Text(text: string): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error(
      "Web Crypto SHA-256 is unavailable in this environment (HTTPS required)."
    );
  }
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Pure helper: validates parsed backup JSON with Zod and separates valid vs malformed rows.
 */
export function sanitizeBackupPayload(raw: unknown): {
  data: FullBackupDataPayload;
  invalidRowsSkipped: number;
} {
  const top = BackupDataSchema.safeParse(raw);
  if (!top.success) {
    throw new Error("Backup data.json does not match Slipbook schema.");
  }

  let invalidRowsSkipped = 0;
  const validExpenses: Expense[] = [];
  for (const row of top.data.expenses) {
    const res = BackupExpenseSchema.safeParse(row);
    if (res.success) {
      const r = res.data as Record<string, unknown>;
      validExpenses.push({
        ...(r as unknown as Expense),
        items: Array.isArray(r.items) ? (r.items as Expense["items"]) : [],
        notes: typeof r.notes === "string" ? r.notes : "",
        tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
        status: r.status === "draft" ? "draft" : "confirmed",
      });
    } else {
      invalidRowsSkipped++;
    }
  }

  return {
    data: {
      expenses: validExpenses,
      accounts: top.data.accounts as unknown as Account[],
      categories: top.data.categories as unknown as CategoryRecord[],
      rules: top.data.rules as unknown as RuleRecord[],
      budgets: top.data.budgets as unknown as BudgetRecord[],
      statement_txns: top.data.statement_txns as unknown as StatementTxn[],
      monthly_closures: top.data.monthly_closures as unknown as MonthlyClosure[],
      settings: top.data.settings,
    },
    invalidRowsSkipped,
  };
}

/**
 * Pure helper: builds manifest + genuine SHA-256 checksum for a full backup payload.
 */
export async function buildBackupManifest(
  data: FullBackupDataPayload,
  images: BackupImageEntry[]
): Promise<{ dataJson: string; manifest: FullBackupManifest }> {
  const dataJson = JSON.stringify(data, null, 2);
  const data_sha256 = await sha256Text(dataJson);

  const manifest: FullBackupManifest = {
    app: "Slipbook",
    schema_version: FULL_BACKUP_SCHEMA_VERSION,
    hash_algo: "sha256",
    exported_at: new Date().toISOString(),
    data_sha256,
    counts: {
      expenses: data.expenses.length,
      images: images.length,
      accounts: data.accounts.length,
      categories: data.categories.length,
      rules: data.rules.length,
      budgets: data.budgets.length,
      statement_txns: data.statement_txns.length,
      monthly_closures: data.monthly_closures.length,
    },
    images,
  };

  return { dataJson, manifest };
}

export async function exportFullArchiveZip(): Promise<FullBackupManifest> {
  const [
    expenses,
    accounts,
    categories,
    rules,
    budgets,
    statement_txns,
    monthly_closures,
    images,
  ] = await Promise.all([
    db.expenses
      .filter((e) => !e.is_deleted && (e.ledger_id || "local-default") !== "sandbox")
      .toArray(),
    db.accounts.toArray(),
    db.categories.toArray(),
    db.rules.toArray(),
    db.budgets.toArray(),
    db.statement_txns.toArray(),
    db.monthly_closures.toArray(),
    db.receipt_images.toArray(),
  ]);

  const data: FullBackupDataPayload = {
    expenses,
    accounts,
    categories,
    rules,
    budgets,
    statement_txns,
    monthly_closures,
    settings: {
      primaryCurrency:
        typeof window !== "undefined"
          ? localStorage.getItem("rt_primary_currency_v2")
          : null,
      lang:
        typeof window !== "undefined" ? localStorage.getItem("rt_lang") : null,
    },
  };

  const zip = new JSZip();
  const imageEntries: BackupImageEntry[] = [];

  for (const img of images) {
    const ext = img.mime_type?.includes("jpeg")
      ? "jpg"
      : img.mime_type?.includes("png")
        ? "png"
        : "webp";
    const filePath = `images/${img.id}.${ext}`;
    zip.file(filePath, img.blob);

    let thumbPath: string | undefined;
    if (img.thumbnail_blob) {
      thumbPath = `thumbnails/${img.id}.webp`;
      zip.file(thumbPath, img.thumbnail_blob);
    }

    imageEntries.push({
      id: img.id,
      sha256: img.sha256,
      mime_type: img.mime_type || "image/webp",
      file: filePath,
      thumbnail_file: thumbPath,
      created_at: img.created_at,
    });
  }

  const { dataJson, manifest } = await buildBackupManifest(data, imageEntries);
  zip.file("data.json", dataJson);
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));

  const zipBlob = await zip.generateAsync({ type: "blob" });
  downloadBlob(
    zipBlob,
    `slipbook-full-backup-${new Date().toISOString().slice(0, 10)}.zip`
  );

  return manifest;
}

export async function inspectBackupFile(file: File): Promise<InspectedArchive> {
  if (file.size > MAX_UNCOMPRESSED_BYTES) {
    throw new Error("Backup file exceeds the 250 MB safety limit.");
  }

  if (file.name.toLowerCase().endsWith(".json")) {
    const raw = await file.text();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error("Invalid JSON backup file.");
    }
    const { data, invalidRowsSkipped } = sanitizeBackupPayload({
      expenses: parsed,
    });
    const { manifest } = await buildBackupManifest(data, []);
    return {
      manifest,
      data,
      zip: new JSZip(),
      checksumValid: true,
      invalidRowsSkipped,
    };
  }

  const zip = await JSZip.loadAsync(file);
  const entryNames = Object.keys(zip.files);
  if (entryNames.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Archive has too many files (limit ${MAX_ZIP_ENTRIES}).`);
  }

  const manifestFile = zip.file("manifest.json");
  const dataFile = zip.file("data.json");
  if (!manifestFile || !dataFile) {
    throw new Error(
      "Invalid Slipbook archive: missing manifest.json or data.json."
    );
  }

  const manifest = JSON.parse(
    await manifestFile.async("text")
  ) as FullBackupManifest;
  const dataJson = await dataFile.async("text");

  if (dataJson.length > MAX_UNCOMPRESSED_BYTES) {
    throw new Error("Uncompressed data.json exceeds safety limit.");
  }

  const computedHash = await sha256Text(dataJson);
  const checksumValid =
    Boolean(manifest.data_sha256) && manifest.data_sha256 === computedHash;

  const { data, invalidRowsSkipped } = sanitizeBackupPayload(
    JSON.parse(dataJson)
  );
  return { manifest, data, zip, checksumValid, invalidRowsSkipped };
}

export async function restoreFullArchive(
  archive: InspectedArchive,
  mode: "merge" | "replace",
  cloudSyncEnabled = false
): Promise<RestoreSummary> {
  const { manifest, data, zip, invalidRowsSkipped } = archive;

  if (mode === "replace") {
    // Clear ALL 12 tables so stale conflicts, cache, reports, or sync queue never pollute restored state
    await db.transaction(
      "rw",
      [
        db.expenses,
        db.receipt_images,
        db.accounts,
        db.categories,
        db.rules,
        db.budgets,
        db.statement_txns,
        db.monthly_closures,
        db.sync_conflicts,
        db.extraction_cache,
        db.reports,
        db.sync_queue,
      ],
      async () => {
        await Promise.all([
          db.expenses.clear(),
          db.receipt_images.clear(),
          db.accounts.clear(),
          db.categories.clear(),
          db.rules.clear(),
          db.budgets.clear(),
          db.statement_txns.clear(),
          db.monthly_closures.clear(),
          db.sync_conflicts.clear(),
          db.extraction_cache.clear(),
          db.reports.clear(),
          db.sync_queue.clear(),
        ]);
      }
    );
  }

  const existingImages = await db.receipt_images.toArray();
  const shaToExistingId = new Map<string, string>();
  for (const img of existingImages) {
    if (img.sha256) shaToExistingId.set(img.sha256, img.id);
  }

  const remappedImageIds = new Map<string, string>();
  let imagesRestored = 0;
  let imagesDeduplicated = 0;
  let totalImageBytes = 0;

  for (const entry of manifest.images ?? []) {
    if (mode === "merge" && entry.sha256 && shaToExistingId.has(entry.sha256)) {
      remappedImageIds.set(entry.id, shaToExistingId.get(entry.sha256)!);
      imagesDeduplicated++;
      continue;
    }

    const zipEntry = zip.file(entry.file);
    if (!zipEntry) continue;
    const rawBytes = await zipEntry.async("arraybuffer");
    totalImageBytes += rawBytes.byteLength;
    if (totalImageBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new Error("Extracted images exceeded 250 MB safety cap.");
    }
    const blob = new Blob([rawBytes], { type: entry.mime_type || "image/webp" });

    let thumbnail_blob: Blob | undefined;
    if (entry.thumbnail_file) {
      const thumbEntry = zip.file(entry.thumbnail_file);
      if (thumbEntry) {
        const thumbBytes = await thumbEntry.async("arraybuffer");
        thumbnail_blob = new Blob([thumbBytes], { type: "image/webp" });
      }
    }

    const imgRecord: LocalReceiptImage = {
      id: entry.id,
      blob,
      thumbnail_blob,
      mime_type: entry.mime_type || "image/webp",
      sha256: entry.sha256,
      size_bytes: blob.size + (thumbnail_blob?.size ?? 0),
      created_at: entry.created_at || new Date().toISOString(),
    };
    await db.receipt_images.put(imgRecord);
    if (entry.sha256) shaToExistingId.set(entry.sha256, entry.id);
    imagesRestored++;
  }

  const normalizedExpenses = (data.expenses ?? []).map((exp) => ({
    ...exp,
    id: exp.id || crypto.randomUUID(),
    ledger_id: exp.ledger_id || "local-default",
    local_image_id: exp.local_image_id
      ? remappedImageIds.get(exp.local_image_id) ?? exp.local_image_id
      : null,
    sync_status: (cloudSyncEnabled ? "pending" : "local_only") as Expense["sync_status"],
    is_deleted: false,
  }));

  if (normalizedExpenses.length > 0) {
    await db.expenses.bulkPut(normalizedExpenses);
  }
  if (data.accounts?.length) await db.accounts.bulkPut(data.accounts);
  if (data.categories?.length) await db.categories.bulkPut(data.categories);
  if (data.rules?.length) await db.rules.bulkPut(data.rules);
  if (data.budgets?.length) await db.budgets.bulkPut(data.budgets);
  if (data.statement_txns?.length) await db.statement_txns.bulkPut(data.statement_txns);
  if (data.monthly_closures?.length) await db.monthly_closures.bulkPut(data.monthly_closures);

  await ensureSeedData();

  if (typeof window !== "undefined" && data.settings) {
    if (data.settings.primaryCurrency) {
      localStorage.setItem("rt_primary_currency_v2", data.settings.primaryCurrency);
    }
    if (data.settings.lang) {
      localStorage.setItem("rt_lang", data.settings.lang);
    }
  }

  return {
    mode,
    expensesRestored: normalizedExpenses.length,
    imagesRestored,
    imagesDeduplicated,
    accountsRestored: data.accounts?.length ?? 0,
    rulesRestored: data.rules?.length ?? 0,
    invalidRowsSkipped,
  };
}
