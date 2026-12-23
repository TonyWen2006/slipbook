"use client";

import JSZip from "jszip";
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
}

export interface RestoreSummary {
  mode: "merge" | "replace";
  expensesRestored: number;
  imagesRestored: number;
  imagesDeduplicated: number;
  accountsRestored: number;
  rulesRestored: number;
}

export async function sha256Text(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic fallback for non-secure test contexts
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * Pure helper: builds manifest + checksum for a full backup payload.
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

/**
 * Exports a complete, self-contained Slipbook archive ZIP:
 * - manifest.json (schema version, counts, SHA-256 integrity hash, image index)
 * - data.json (all Dexie tables + settings)
 * - images/<id>.<ext> (full receipt blobs)
 * - thumbnails/<id>.webp (thumbnail blobs when present)
 */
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
    db.expenses.filter((e) => !e.is_deleted).toArray(),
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
          ? localStorage.getItem("rt_primary_currency")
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

/**
 * Inspects a ZIP backup (or legacy JSON expense array) before restoring,
 * verifying manifest integrity and returning preview counts.
 */
export async function inspectBackupFile(file: File): Promise<InspectedArchive> {
  if (file.name.toLowerCase().endsWith(".json")) {
    const raw = await file.text();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error("Invalid JSON backup file.");
    }
    const data: FullBackupDataPayload = {
      expenses: parsed as Expense[],
      accounts: [],
      categories: [],
      rules: [],
      budgets: [],
      statement_txns: [],
      monthly_closures: [],
      settings: {},
    };
    const { manifest } = await buildBackupManifest(data, []);
    return { manifest, data, zip: new JSZip(), checksumValid: true };
  }

  const zip = await JSZip.loadAsync(file);
  const manifestFile = zip.file("manifest.json");
  const dataFile = zip.file("data.json");
  if (!manifestFile || !dataFile) {
    throw new Error("Invalid Slipbook archive: missing manifest.json or data.json.");
  }

  const manifest = JSON.parse(await manifestFile.async("text")) as FullBackupManifest;
  const dataJson = await dataFile.async("text");
  const computedHash = await sha256Text(dataJson);
  const checksumValid =
    !manifest.data_sha256 || manifest.data_sha256 === computedHash;

  const data = JSON.parse(dataJson) as FullBackupDataPayload;
  return { manifest, data, zip, checksumValid };
}

/**
 * Restores an inspected archive into Dexie using either:
 * - "merge": deduplicates receipt images by SHA-256 and merges all tables non-destructively
 * - "replace": clears existing tables first and restores the full snapshot cleanly
 */
export async function restoreFullArchive(
  archive: InspectedArchive,
  mode: "merge" | "replace",
  cloudSyncEnabled = false
): Promise<RestoreSummary> {
  const { manifest, data, zip } = archive;

  if (mode === "replace") {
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
      ],
      async () => {
        await db.expenses.clear();
        await db.receipt_images.clear();
        await db.accounts.clear();
        await db.categories.clear();
        await db.rules.clear();
        await db.budgets.clear();
        await db.statement_txns.clear();
        await db.monthly_closures.clear();
      }
    );
  }

  // Build SHA-256 -> existing image id map for deduplication during merge
  const existingImages = await db.receipt_images.toArray();
  const shaToExistingId = new Map<string, string>();
  for (const img of existingImages) {
    if (img.sha256) shaToExistingId.set(img.sha256, img.id);
  }

  // Track remapped image IDs when an incoming image duplicates an existing SHA-256
  const remappedImageIds = new Map<string, string>();
  let imagesRestored = 0;
  let imagesDeduplicated = 0;

  for (const entry of manifest.images ?? []) {
    if (mode === "merge" && entry.sha256 && shaToExistingId.has(entry.sha256)) {
      remappedImageIds.set(entry.id, shaToExistingId.get(entry.sha256)!);
      imagesDeduplicated++;
      continue;
    }

    const zipEntry = zip.file(entry.file);
    if (!zipEntry) continue;
    const rawBytes = await zipEntry.async("arraybuffer");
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
    local_image_id: exp.local_image_id
      ? remappedImageIds.get(exp.local_image_id) ?? exp.local_image_id
      : null,
    sync_status: (cloudSyncEnabled ? "pending" : "local_only") as Expense["sync_status"],
    is_deleted: false,
  }));

  if (normalizedExpenses.length > 0) {
    await db.expenses.bulkPut(normalizedExpenses);
  }
  if (data.accounts?.length) {
    await db.accounts.bulkPut(data.accounts);
  }
  if (data.categories?.length) {
    await db.categories.bulkPut(data.categories);
  }
  if (data.rules?.length) {
    await db.rules.bulkPut(data.rules);
  }
  if (data.budgets?.length) {
    await db.budgets.bulkPut(data.budgets);
  }
  if (data.statement_txns?.length) {
    await db.statement_txns.bulkPut(data.statement_txns);
  }
  if (data.monthly_closures?.length) {
    await db.monthly_closures.bulkPut(data.monthly_closures);
  }

  await ensureSeedData();

  if (typeof window !== "undefined" && data.settings) {
    if (data.settings.primaryCurrency) {
      localStorage.setItem("rt_primary_currency", data.settings.primaryCurrency);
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
  };
}
