import type { Expense } from "@/lib/types/expense";
import type { MonthlyCloseSummary } from "@/lib/monthly-close";

export function canAttachReceipt(expense: Expense): boolean {
  return !expense.is_deleted && expense.status === "confirmed" &&
    expense.sync_status !== "pending_extract" &&
    ["expense", "refund", "income"].includes(expense.type ?? "expense") &&
    !expense.local_image_id && !expense.receipt_image_path;
}

/** Only show existing expense records whose proof can improve monthly coverage. */
export function receiptAttachmentTargets(summary: MonthlyCloseSummary, expenses: Expense[]): Expense[] {
  const ids = new Set(summary.hasStatements
    ? summary.report.statementResults.flatMap(r => r.confirmed
      ? (r.comboExpenses ?? (r.bestExpense ? [r.bestExpense] : [])).map(e => e.id)
      : [])
    : expenses.filter(e => e.transaction_date.startsWith(summary.month)).map(e => e.id));
  return expenses.filter(e => ids.has(e.id) && (e.type ?? "expense") === "expense" && canAttachReceipt(e));
}

export function attachReceiptMetadata(expense: Expense, imageId: string, sha256: string,
  perceptualHash: string, now: string, cloudSyncEnabled: boolean): Expense {
  if (!canAttachReceipt(expense)) throw new Error("Receipt already exists or expense is unavailable");
  const pending = expense.ledger_id !== "sandbox" &&
    (cloudSyncEnabled || expense.sync_status === "synced" || expense.sync_status === "pending" || expense.sync_base_version != null);
  return {
    ...expense,
    local_image_id: imageId,
    image_hash: sha256,
    perceptual_hash: perceptualHash || null,
    tags: expense.tags.filter(tag => tag !== "missing-receipt"),
    version: (expense.version ?? 1) + 1,
    updated_at: now,
    sync_status: pending ? "pending" : "local_only",
  };
}
