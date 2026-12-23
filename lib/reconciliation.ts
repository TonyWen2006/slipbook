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

/**
 * Statement ↔ Receipt matching score (0–100, or -1 if incompatible):
 * - Amount:   up to 40 pts
 * - Date:     up to 25 pts (0d=25, ±1d=20, ±3d=12, ±7d=5)
 * - Merchant: up to 25 pts
 * - Account:  up to 10 pts
 */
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
  bucket: "auto_matched" | "pending_review" | "unmatched";
}

export function computeReconciliation(
  txns: StatementTxn[],
  expenses: Expense[]
): ReconciliationCandidate[] {
  const activeExpenses = expenses.filter((e) => !e.is_deleted);
  const usedExpenseIds = new Set<string>();

  return txns.map((txn) => {
    if (txn.match_status === "matched" && txn.matched_expense_id) {
      const matched =
        activeExpenses.find((e) => e.id === txn.matched_expense_id) ?? null;
      if (matched) usedExpenseIds.add(matched.id);
      return {
        txn,
        bestExpense: matched,
        score: txn.match_score ?? 100,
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

    if (best && bestScore >= 80) {
      usedExpenseIds.add(best.id);
      return {
        txn,
        bestExpense: best,
        score: bestScore,
        bucket: "auto_matched",
      };
    }

    if (best && bestScore >= 55) {
      return {
        txn,
        bestExpense: best,
        score: bestScore,
        bucket: "pending_review",
      };
    }

    return {
      txn,
      bestExpense: null,
      score: Math.max(0, bestScore),
      bucket: "unmatched",
    };
  });
}
