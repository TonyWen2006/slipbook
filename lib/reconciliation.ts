import type { Expense, StatementTxn } from "@/lib/types/expense";

export function normalizeMerchantName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/有限公司|分公司|分店|ltd\.?|limited|inc\.?|co\.?/gi, "")
    .replace(/[\s\-_()（）【】\[\]]+/g, "");
}

export function merchantSimilarity(a: string, b: string): number {
  const na = normalizeMerchantName(a);
  const nb = normalizeMerchantName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.85;

  const setA = new Set(na.split(""));
  const setB = new Set(nb.split(""));
  let inter = 0;
  for (const ch of setA) {
    if (setB.has(ch)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function dayDiff(dateA: string, dateB: string): number {
  const d1 = new Date(dateA.slice(0, 10)).getTime();
  const d2 = new Date(dateB.slice(0, 10)).getTime();
  if (Number.isNaN(d1) || Number.isNaN(d2)) return 999;
  return Math.abs(Math.round((d1 - d2) / 86400000));
}

export function scoreReconciliationMatch(
  txn: Pick<StatementTxn, "amount" | "txn_time" | "merchant" | "account_id" | "direction">,
  exp: Pick<Expense, "total_amount" | "transaction_date" | "merchant_name" | "account_id" | "type">
): number {
  const expType = exp.type ?? "expense";
  if (txn.direction === "out" && expType !== "expense") return -1;
  if (txn.direction === "in" && expType !== "income" && expType !== "refund") {
    return -1;
  }

  let score = 0;
  const expAmt = Math.abs(exp.total_amount);
  const txnAmt = Math.abs(txn.amount);
  const diff = Math.abs(txnAmt - expAmt);

  if (diff < 0.01) score += 40;
  else if (expAmt > 0 && diff / expAmt < 0.005) score += 32;
  else if (diff < 1) score += 20;
  else if (diff < 5) score += 8;
  else return -1;

  const d = dayDiff(txn.txn_time, exp.transaction_date);
  if (d === 0) score += 25;
  else if (d <= 1) score += 20;
  else if (d <= 3) score += 12;
  else if (d <= 7) score += 5;
  else return -1;

  score += Math.round(25 * merchantSimilarity(txn.merchant, exp.merchant_name));

  if (txn.account_id && exp.account_id && txn.account_id === exp.account_id) {
    score += 10;
  }

  return score;
}

export interface ReconciliationCandidate {
  txn: StatementTxn;
  bestExpense: Expense | null;
  score: number;
  amountDiff: number;
  bucket: "auto_matched" | "amount_mismatch" | "pending_review" | "unmatched";
}

export interface TwoWayReconciliationReport {
  statementResults: ReconciliationCandidate[];
  /** Ledger expenses within the statement date window that have no matching statement txn */
  ledgerOnlyExpenses: Expense[];
}

export function computeReconciliation(
  txns: StatementTxn[],
  expenses: Expense[]
): ReconciliationCandidate[] {
  return computeTwoWayReconciliation(txns, expenses).statementResults;
}

/**
 * Two-way reconciliation:
 * - auto_matched:    score >= 80 and exact amount (< 0.01 diff)
 * - amount_mismatch: same merchant/date window (score >= 55) but amount differs (>= 0.01)
 * - pending_review:  score 55..79 with exact amount
 * - unmatched:       statement has txn, ledger has none (missing receipt / unlogged)
 * - ledgerOnlyExpenses: ledger has expense in statement date range, statement has none
 */
export function computeTwoWayReconciliation(
  txns: StatementTxn[],
  expenses: Expense[]
): TwoWayReconciliationReport {
  const activeExpenses = expenses.filter(
    (e) => !e.is_deleted && (e.type ?? "expense") === "expense"
  );
  const usedExpenseIds = new Set<string>();

  const statementResults: ReconciliationCandidate[] = txns.map((txn) => {
    if (txn.match_status === "matched" && txn.matched_expense_id) {
      const matched =
        activeExpenses.find((e) => e.id === txn.matched_expense_id) ?? null;
      if (matched) usedExpenseIds.add(matched.id);
      const diff = matched
        ? Number(Math.abs(txn.amount - matched.total_amount).toFixed(2))
        : 0;
      return {
        txn,
        bestExpense: matched,
        score: txn.match_score ?? 100,
        amountDiff: diff,
        bucket: "auto_matched",
      };
    }

    let best: Expense | null = null;
    let bestScore = -1;

    for (const exp of activeExpenses) {
      if (usedExpenseIds.has(exp.id)) continue;
      const s = scoreReconciliationMatch(txn, exp);
      if (s > bestScore) {
        bestScore = s;
        best = exp;
      }
    }

    if (best && bestScore >= 55) {
      const diff = Number(Math.abs(txn.amount - best.total_amount).toFixed(2));
      if (bestScore >= 80 && diff < 0.01) {
        usedExpenseIds.add(best.id);
        return {
          txn,
          bestExpense: best,
          score: bestScore,
          amountDiff: diff,
          bucket: "auto_matched",
        };
      }
      if (diff >= 0.01) {
        usedExpenseIds.add(best.id);
        return {
          txn,
          bestExpense: best,
          score: bestScore,
          amountDiff: diff,
          bucket: "amount_mismatch",
        };
      }
      return {
        txn,
        bestExpense: best,
        score: bestScore,
        amountDiff: diff,
        bucket: "pending_review",
      };
    }

    return {
      txn,
      bestExpense: null,
      score: Math.max(0, bestScore),
      amountDiff: 0,
      bucket: "unmatched",
    };
  });

  // Compute reverse gap: ledger expenses inside statement date range with no matching txn
  let ledgerOnlyExpenses: Expense[] = [];
  if (txns.length > 0) {
    const dates = txns.map((t) => t.txn_time.slice(0, 10)).sort();
    const minDate = dates[0];
    const maxDate = dates[dates.length - 1];
    ledgerOnlyExpenses = activeExpenses.filter(
      (e) =>
        !usedExpenseIds.has(e.id) &&
        e.match_status !== "matched" &&
        e.match_status !== "ignored" &&
        e.transaction_date >= minDate &&
        e.transaction_date <= maxDate
    );
  }

  return { statementResults, ledgerOnlyExpenses };
}
