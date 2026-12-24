import { convertAmount, FALLBACK_RATES } from "@/lib/exchange-rates";
import {
  computeTwoWayReconciliation,
  type TwoWayReconciliationReport,
} from "@/lib/reconciliation";
import type {
  Currency,
  Expense,
  MonthlyClosure,
  StatementTxn,
} from "@/lib/types/expense";

export interface MonthlyCloseSummary {
  month: string; // YYYY-MM
  monthLabelZh: string;
  monthLabelEn: string;
  hasStatements: boolean;
  totalCount: number;
  matchedCount: number;
  pendingCount: number;
  missingReceiptCount: number;
  missingReceiptAmount: number;
  amountMismatchCount: number;
  ledgerOnlyCount: number;
  evidenceCoveragePct: number;
  currency: Currency;
  unresolvedIds: string[];
  report: TwoWayReconciliationReport;
}

/**
 * Computes the Monthly Close status for a given YYYY-MM month by combining
 * imported statement transactions and local ledger expenses (with or without receipt images).
 */
export function computeMonthlyCloseSummary(params: {
  month: string; // YYYY-MM
  expenses: Expense[];
  statementTxns: StatementTxn[];
  primaryCurrency: Currency;
  rates?: Record<string, number>;
}): MonthlyCloseSummary {
  const { month, expenses, statementTxns, primaryCurrency, rates = FALLBACK_RATES } = params;
  const [, mm] = month.split("-");
  const monthNum = Number(mm || 1);
  const monthLabelZh = `${monthNum} 月`;
  const monthLabelEn = new Date(`${month}-01T00:00:00Z`).toLocaleString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

  const monthExpenses = expenses.filter(
    (e) =>
      !e.is_deleted &&
      (e.type ?? "expense") === "expense" &&
      e.status === "confirmed" &&
      (e.transaction_date || "").startsWith(month)
  );

  const monthTxns = statementTxns.filter(
    (t) =>
      t.direction === "out" && t.suggested_type !== "transfer" &&
      t.match_status !== "ignored" &&
      (t.txn_time || "").startsWith(month)
  );

  const report = computeTwoWayReconciliation(monthTxns, monthExpenses);
  const hasReceipt = (e: Expense) => Boolean(e.local_image_id || e.receipt_image_path);
  const drafts = expenses.filter((e) => !e.is_deleted && e.status === "draft" && e.transaction_date.startsWith(month));

  if (monthTxns.length > 0) {
    const matched = report.statementResults.filter(
      (r) => r.bucket === "auto_matched"
    );
    const mismatches = report.statementResults.filter(
      (r) => r.bucket === "amount_mismatch"
    );
    const pendingReview = report.statementResults.filter(
      (r) => r.bucket === "pending_review"
    );
    // Coverage is actual linked proof, not just a matching ledger entry. A tentative
    // candidate is not proof of this statement transaction until confirmed.
    const withoutEvidence = report.statementResults.filter((r) => {
      const linked = r.comboExpenses ?? (r.bestExpense ? [r.bestExpense] : []);
      return !r.confirmed || linked.length === 0 || !linked.every(hasReceipt);
    });

    const missingReceiptAmount = Number(
      withoutEvidence.reduce((s, r) => s + convertAmount(r.txn.amount, r.txn.currency, primaryCurrency, rates), 0).toFixed(2)
    );
    const unresolvedIds = [...new Set([
      ...withoutEvidence.map((r) => r.txn.id),
      ...mismatches.map((r) => r.txn.id),
      ...pendingReview.map((r) => r.txn.id),
      ...drafts.map((e) => e.id),
    ])];
    const totalCount = monthTxns.length;
    const matchedCount = matched.filter((r) => r.confirmed).length;
    const pendingCount = unresolvedIds.length;
    const evidenceCoveragePct =
      totalCount > 0 ? Math.round(((totalCount - withoutEvidence.length) / totalCount) * 100) : 100;

    return {
      month,
      monthLabelZh,
      monthLabelEn,
      hasStatements: true,
      totalCount,
      matchedCount,
      pendingCount,
      missingReceiptCount: withoutEvidence.length,
      missingReceiptAmount,
      amountMismatchCount: mismatches.length,
      ledgerOnlyCount: report.ledgerOnlyExpenses.length,
      evidenceCoveragePct,
      currency: primaryCurrency,
      unresolvedIds,
      report,
    };
  }

  // Fallback when user hasn't imported a bank/Alipay statement yet:
  // measure receipt image / proof coverage across this month's expenses.
  const totalCount = monthExpenses.length;
  const withEvidence = monthExpenses.filter(
    (e) => Boolean(e.local_image_id || e.receipt_image_path)
  );
  const withoutEvidence = monthExpenses.filter(
    (e) => !e.local_image_id && !e.receipt_image_path
  );

  const missingReceiptAmount = Number(
    withoutEvidence.reduce((s, e) => s + convertAmount(e.total_amount, e.currency, primaryCurrency, rates), 0).toFixed(2)
  );
  const evidenceCoveragePct =
    totalCount > 0 ? Math.round((withEvidence.length / totalCount) * 100) : 100;

  return {
    month,
    monthLabelZh,
    monthLabelEn,
    hasStatements: false,
    totalCount,
    matchedCount: withEvidence.length,
    pendingCount: drafts.length + withoutEvidence.length,
    missingReceiptCount: withoutEvidence.length,
    missingReceiptAmount,
    amountMismatchCount: 0,
    ledgerOnlyCount: 0,
    evidenceCoveragePct,
    currency: primaryCurrency,
    unresolvedIds: [...new Set([...withoutEvidence.map((e) => e.id), ...drafts.map((e) => e.id)])],
    report,
  };
}

export function buildMonthlyClosureRecord(
  summary: MonthlyCloseSummary,
  notes?: string
): MonthlyClosure {
  return {
    month: summary.month,
    total_count: summary.totalCount,
    matched_count: summary.matchedCount,
    missing_receipt_count: summary.missingReceiptCount,
    missing_receipt_amount: summary.missingReceiptAmount,
    evidence_coverage_pct: summary.evidenceCoveragePct,
    currency: summary.currency,
    unresolved_ids: summary.unresolvedIds,
    notes,
    closed_at: new Date().toISOString(),
  };
}
