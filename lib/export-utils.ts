"use client";

import JSZip from "jszip";
import { getLocalImageBlob } from "@/lib/db/dexie";
import { getReceiptSignedUrl } from "@/lib/supabase/expenses";
import type { Expense } from "@/lib/types/expense";

function escapeCsvCell(value: unknown): string {
  let str = String(value ?? "");
  // Prevent Excel / Sheets CSV formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildExpensesCsv(expenses: Expense[]): string {
  const headers = [
    "Date",
    "Merchant",
    "Amount",
    "Currency",
    "Category",
    "Tags",
    "Items",
    "Notes",
    "Warranty",
  ];
  const rows = expenses.map((e) => [
    e.transaction_date,
    e.merchant_name,
    e.total_amount.toFixed(2),
    e.currency,
    e.category,
    e.tags.join("; "),
    e.items.map((i) => `${i.name} x${i.quantity} (${i.total_price})`).join(" | "),
    e.notes,
    e.is_warranty ? `${e.warranty_months || 12}m` : "",
  ]);

  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) => r.map(escapeCsvCell).join(",")),
  ];
  // UTF-8 BOM so Excel opens Chinese characters cleanly
  return "\uFEFF" + lines.join("\r\n");
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportExpensesJson(expenses: Expense[]): void {
  const blob = new Blob([JSON.stringify(expenses, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  downloadBlob(
    blob,
    `slipbook-backup-${new Date().toISOString().slice(0, 10)}.json`
  );
}

export function exportExpensesCsv(expenses: Expense[], prefix = "expenses"): void {
  const csv = buildExpensesCsv(expenses);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  downloadBlob(
    blob,
    `${prefix}-${new Date().toISOString().slice(0, 10)}.csv`
  );
}

/**
 * V3 Reimbursement Package Export:
 * Bundles a summary CSV + every receipt image (from local Dexie or Supabase Signed URL)
 * into a single client-side ZIP file with zero server compute.
 */
export async function exportReimbursementZip(
  expenses: Expense[],
  tagLabel = "reimburse"
): Promise<{ fileCount: number; imageCount: number }> {
  const zip = new JSZip();
  zip.file("summary.csv", buildExpensesCsv(expenses));

  const imgFolder = zip.folder("receipts");
  let imageCount = 0;

  for (let i = 0; i < expenses.length; i++) {
    const e = expenses[i];
    let blob: Blob | null = null;

    if (e.local_image_id) {
      blob = await getLocalImageBlob(e.local_image_id);
    }
    if (!blob && e.receipt_image_path) {
      try {
        const signed = await getReceiptSignedUrl(e.receipt_image_path);
        if (signed) {
          const res = await fetch(signed);
          if (res.ok) blob = await res.blob();
        }
      } catch {
        // skip unreachable remote image
      }
    }

    if (blob && imgFolder) {
      const ext = blob.type.includes("jpeg")
        ? "jpg"
        : blob.type.includes("png")
          ? "png"
          : "webp";
      const safeMerchant = e.merchant_name
        .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, "_")
        .slice(0, 24);
      const filename = `${String(i + 1).padStart(2, "0")}_${e.transaction_date}_${safeMerchant}_${e.total_amount.toFixed(2)}.${ext}`;
      imgFolder.file(filename, blob);
      imageCount++;
    }
  }

  const zipBlob = await zip.generateAsync({ type: "blob" });
  downloadBlob(
    zipBlob,
    `reimbursement-${tagLabel}-${new Date().toISOString().slice(0, 10)}.zip`
  );

  return { fileCount: expenses.length, imageCount };
}
