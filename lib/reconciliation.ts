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

  const d = dayDiff(txn.txn_time, exp.transaction_date);
  if (d > 7) return -1;

  const merchSim = merchantSimilarity(txn.merchant, exp.merchant_name);
  const expAmt = Math.abs(exp.total_amount);
  const txnAmt = Math.abs(txn.amount);
  const diff = Math.abs(txnAmt - expAmt);
  const relDiff = expAmt > 0 ? diff / expAmt : 1;

  let score = 0;
  if (diff < 0.01) score += 40;
  else if (relDiff < 0.005) score += 32;
  else if (diff < 1) score += 22;
  else if (diff < 5) score += 14;
  // Allow up to 16% difference (e.g., 10% service charge / tip / FX spread) when merchant & date match closely
  else if (relDiff <= 0.16 && merchSim >= 0.7 && d <= 2) score += 12;
  else return -1;

  if (d === 0) score += 25;
  else if (d <= 1) score += 20;
  else if (d <= 3) score += 12;
  else score += 5;

  score += Math.round(25 * merchSim);

  if (txn.account_id && exp.account_id && txn.account_id === exp.account_id) {
    score += 10;
  }

  return score;
}

function explainMatch(
  txn: StatementTxn,
  exp: Expense,
  diff: number
): { reasonZh: string; reasonEn: string } {
  const d = dayDiff(txn.txn_time, exp.transaction_date);
  const signedDiff = Number((txn.amount - exp.total_amount).toFixed(2));
  const pct =
    exp.total_amount > 0
      ? Number(((signedDiff / exp.total_amount) * 100).toFixed(1))
      : 0;

  if (diff < 0.01) {
    return {
      reasonZh: d === 0 ? "同日 · 商户与金额一致" : `相差 ${d} 天 · 金额一致`,
      reasonEn: d === 0 ? "Same day · exact amount" : `${d}d apart · exact amount`,
    };
  }

  if (pct >= 8 && pct <= 15) {
    return {
      reasonZh: `差额 +${pct}%（可能含加一服务费或小费）`,
      reasonEn: `+${pct}% higher (likely service charge or tip)`,
    };
  }
  if (txn.currency !== exp.currency) {
    return {
      reasonZh: `跨币种入账（${exp.currency} → ${txn.currency} 汇率差异）`,
      reasonEn: `FX spread (${exp.currency} → ${txn.currency})`,
    };
  }
  return {
    reasonZh:
      signedDiff > 0
        ? `账单多 ${txn.currency} ${diff.toFixed(2)}（可能含手续费/小费）`
        : `账单少 ${txn.currency} ${diff.toFixed(2)}（可能含折扣/立减）`,
    reasonEn:
      signedDiff > 0
        ? `Statement +${txn.currency} ${diff.toFixed(2)} higher (fee/tip)`
        : `Statement -${txn.currency} ${diff.toFixed(2)} lower (discount)`,
  };
}

export interface ReconciliationCandidate {
  txn: StatementTxn;
  bestExpense: Expense | null;
  /** Many-to-one combo match: 2-3 receipts summing to 1 statement txn */
  comboExpenses?: Expense[];
  score: number;
  amountDiff: number;
  reasonZh?: string;
  reasonEn?: string;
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
 * Reconciliation 2.0 (Two-Way + Explainable Diff + Many-to-One Combo Matching):
 * - auto_matched:    score >= 80 and exact amount (< 0.01 diff)
 * - amount_mismatch: same merchant/date window (score >= 55) but amount differs (tip/FX/discount)
 * - pending_review:  score 55..79 exact amount OR 2-3 receipt combo summing to 1 statement txn
 * - unmatched:       statement has txn, ledger has none (missing receipt)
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
      if (txn.matched_expense_ids?.length) {
        for (const id of txn.matched_expense_ids) usedExpenseIds.add(id);
      }
      const diff = matched
        ? Number(Math.abs(txn.amount - matched.total_amount).toFixed(2))
        : 0;
      return {
        txn,
        bestExpense: matched,
        score: txn.match_score ?? 100,
        amountDiff: diff,
        reasonZh: txn.match_reason || "已确认匹配",
        reasonEn: txn.match_reason || "Confirmed match",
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
      const { reasonZh, reasonEn } = explainMatch(txn, best, diff);
      if (bestScore >= 80 && diff < 0.01) {
        usedExpenseIds.add(best.id);
        return {
          txn,
          bestExpense: best,
          score: bestScore,
          amountDiff: diff,
          reasonZh,
          reasonEn,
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
          reasonZh,
          reasonEn,
          bucket: "amount_mismatch",
        };
      }
      usedExpenseIds.add(best.id);
      return {
        txn,
        bestExpense: best,
        score: bestScore,
        amountDiff: diff,
        reasonZh,
        reasonEn,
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

  // Pass 2: Many-to-one combo matching (2 or 3 unused receipts within ±1 day summing to 1 statement txn)
  for (let idx = 0; idx < statementResults.length; idx++) {
    const item = statementResults[idx];
    if (item.bucket !== "unmatched") continue;

    const pool = activeExpenses.filter(
      (e) =>
        !usedExpenseIds.has(e.id) &&
        dayDiff(item.txn.txn_time, e.transaction_date) <= 1 &&
        e.total_amount > 0 &&
        e.total_amount < item.txn.amount
    );

    let foundCombo: Expense[] | null = null;

    // Try pairs (2 receipts = 1 statement txn)
    for (let i = 0; i < pool.length && !foundCombo; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        if (Math.abs(pool[i].total_amount + pool[j].total_amount - item.txn.amount) <= 0.02) {
          foundCombo = [pool[i], pool[j]];
          break;
        }
      }
    }

    // Try triples (3 receipts = 1 statement txn, bounded to first 15 pool items for O(1) speed)
    if (!foundCombo && pool.length >= 3) {
      const capped = pool.slice(0, 15);
      for (let i = 0; i < capped.length && !foundCombo; i++) {
        for (let j = i + 1; j < capped.length && !foundCombo; j++) {
          for (let k = j + 1; k < capped.length; k++) {
            const sum =
              capped[i].total_amount +
              capped[j].total_amount +
              capped[k].total_amount;
            if (Math.abs(sum - item.txn.amount) <= 0.02) {
              foundCombo = [capped[i], capped[j], capped[k]];
              break;
            }
          }
        }
      }
    }

    if (foundCombo) {
      for (const e of foundCombo) usedExpenseIds.add(e.id);
      statementResults[idx] = {
        ...item,
        bestExpense: foundCombo[0],
        comboExpenses: foundCombo,
        score: 78,
        amountDiff: 0,
        reasonZh: `组合匹配：${foundCombo.length} 张小票合计 = 1 笔账单`,
        reasonEn: `Combo match: ${foundCombo.length} receipts sum to 1 statement txn`,
        bucket: "pending_review",
      };
    }
  }

  // Compute statement date window for reverse (ledger-only) detection
  const txnDates = txns
    .map((t) => t.txn_time.slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();

  let ledgerOnlyExpenses: Expense[] = [];
  if (txnDates.length > 0) {
    const minDate = txnDates[0];
    const maxDate = txnDates[txnDates.length - 1];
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
