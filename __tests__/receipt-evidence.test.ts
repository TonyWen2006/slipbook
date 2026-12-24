import { describe, expect, it } from "vitest";
import { attachReceiptMetadata, canAttachReceipt, receiptAttachmentTargets } from "@/lib/receipt-evidence";
import { computeMonthlyCloseSummary } from "@/lib/monthly-close";
import type { Expense, StatementTxn } from "@/lib/types/expense";

const expense = (patch: Partial<Expense> = {}): Expense => ({
  id: "e1", user_id: "local", ledger_id: "local-default", account_id: "bank", type: "expense",
  merchant_name: "Cafe", transaction_date: "2026-12-20", total_amount: 100, base_amount: 100,
  base_currency: "HKD", fx_rate: 1, currency: "HKD", category: "food", items: [], notes: "note",
  tags: ["missing-receipt", "work"], receipt_image_path: null,
  status: "confirmed", sync_status: "local_only", created_at: "", updated_at: "", ...patch,
});
const txn: StatementTxn = {
  id: "t1", ledger_id: "local-default", account_id: "bank", txn_time: "2026-12-20", merchant: "Cafe",
  amount: 100, currency: "HKD", direction: "out", source: "bank_csv", external_id: "ref",
  match_status: "matched", matched_expense_id: "e1", import_batch_id: "batch", created_at: "",
};
const summary = (expenses: Expense[], statementTxns: StatementTxn[] = []) =>
  computeMonthlyCloseSummary({ month: "2026-12", primaryCurrency: "HKD", expenses, statementTxns });

describe("Attach receipt to existing expense", () => {
  it("preserves ledger fields, removes missing marker and queues cloud edits", () => {
    const e = expense({ sync_status: "synced", version: 4, sync_base_version: 4 });
    const next = attachReceiptMetadata(e, "img", "hash", "ph", "now", false);
    expect(next).toMatchObject({ id: "e1", total_amount: 100, currency: "HKD", base_amount: 100,
      fx_rate: 1, notes: "note", tags: ["work"], local_image_id: "img", image_hash: "hash",
      version: 5, sync_base_version: 4, sync_status: "pending" });
    expect(e.local_image_id).toBeUndefined();
    expect(() => attachReceiptMetadata(next, "img2", "hash", "", "now", true)).toThrow();
  });
  it("never offers attachment for deleted records, drafts, transfers or existing receipts", () => {
    for (const patch of [{ is_deleted: true }, { status: "draft" }, { type: "transfer" },
      { receipt_image_path: "remote" }, { local_image_id: "local" }, { sync_status: "pending_extract" }] as Partial<Expense>[]) {
      expect(canAttachReceipt(expense(patch))).toBe(false);
    }
  });
  it("keeps sandbox attachments local", () => {
    expect(attachReceiptMetadata(expense({ ledger_id: "sandbox" }), "img", "hash", "", "now", true).sync_status).toBe("local_only");
  });
  it("updates monthly evidence coverage without creating a second expense", () => {
    const e = expense();
    for (const txns of [[], [txn]]) {
      const before = summary([e], txns);
      expect(receiptAttachmentTargets(before, [e]).map(x => x.id)).toEqual(["e1"]);
      expect(before.evidenceCoveragePct).toBe(0);
      const after = attachReceiptMetadata(e, "img", "hash", "", "now", false);
      const result = summary([after], txns);
      expect(result.totalCount).toBe(1);
      expect(result.evidenceCoveragePct).toBe(100);
      expect(result.pendingCount).toBe(0);
      expect(receiptAttachmentTargets(result, [after])).toEqual([]);
    }
  });
  it("does not offer a tentative statement match as confirmed proof", () => {
    const e = expense();
    const expenses = [e, expense({ id: "e2" })];
    const report = summary(expenses, [{ ...txn, match_status: "unmatched", matched_expense_id: null }]);
    expect(receiptAttachmentTargets(report, expenses)).toEqual([]);
  });
});
