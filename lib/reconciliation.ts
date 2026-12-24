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

// Never compare nominal amounts across currencies or known different accounts.
function compatibleScope(
  txn: Pick<StatementTxn, "currency" | "account_id" | "ledger_id">,
  exp: Pick<Expense, "currency" | "account_id" | "ledger_id">
): boolean {
  return txn.currency === exp.currency &&
    txn.ledger_id === (exp.ledger_id ?? "local-default") &&
    (!txn.account_id || !exp.account_id || txn.account_id === exp.account_id);
}

function directionMatches(txn: StatementTxn, exp: Expense): boolean {
  const type = exp.type ?? "expense";
  return txn.direction === "out" ? type === "expense" : type === "income" || type === "refund";
}

export function scoreReconciliationMatch(
  txn: Pick<StatementTxn, "amount" | "txn_time" | "merchant" | "account_id" | "direction" | "currency" | "ledger_id">,
  exp: Pick<Expense, "total_amount" | "transaction_date" | "merchant_name" | "account_id" | "type" | "currency" | "ledger_id">
): number {
  if (!compatibleScope(txn, exp)) return -1;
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

/**
 * Hungarian (Kuhn-Munkres) algorithm for maximum-weight bipartite assignment.
 * Guarantees globally optimal pairing across all transactions and receipts so an
 * earlier mismatch/ambiguous row never greedily steals an exact receipt from a later row.
 * Returns Map<rowIndex, colIndex> for edges with weight > 0.
 */
function solveMaxWeightAssignment(weights: number[][]): Map<number, number> {
  const rows = weights.length;
  if (rows === 0) return new Map();
  const cols = weights[0]?.length ?? 0;
  if (cols === 0) return new Map();

  const n = Math.max(rows, cols);
  let maxW = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      if (weights[i][j] > maxW) maxW = weights[i][j];
    }
  }
  if (maxW <= 0) return new Map();

  // Convert max-weight to min-cost on an n x n padded matrix (1-indexed for clean Kuhn-Munkres)
  const cost: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(n + 1).fill(maxW)
  );
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const w = Math.max(0, weights[i][j]);
      cost[i + 1][j + 1] = maxW - w;
    }
  }

  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const cur = cost[i0][j] - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const assignment = new Map<number, number>();
  for (let j = 1; j <= cols; j++) {
    const rowIdx = p[j] - 1;
    const colIdx = j - 1;
    if (rowIdx >= 0 && rowIdx < rows && weights[rowIdx][colIdx] > 0) {
      assignment.set(rowIdx, colIdx);
    }
  }
  return assignment;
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

/**
 * Deterministic full-pool two-pointer 2-sum & 3-sum combo matcher (O(n^2), zero arbitrary slicing).
 */
function findDeterministicCombo(pool: Expense[], target: number): Expense[] | null {
  if (pool.length < 2) return null;
  // Sort deterministically by amount ascending, then id ascending
  const sorted = [...pool].sort(
    (a, b) => a.total_amount - b.total_amount || a.id.localeCompare(b.id)
  );
  const tol = 0.02;

  // 1) Two-pointer 2-sum
  let l = 0;
  let r = sorted.length - 1;
  while (l < r) {
    const sum = sorted[l].total_amount + sorted[r].total_amount;
    if (Math.abs(sum - target) <= tol) {
      return [sorted[l], sorted[r]];
    }
    if (sum < target) l++;
    else r--;
  }

  // 2) Fixed-one + two-pointer 3-sum across the ENTIRE sorted pool
  if (sorted.length >= 3) {
    for (let i = 0; i < sorted.length - 2; i++) {
      let lo = i + 1;
      let hi = sorted.length - 1;
      while (lo < hi) {
        const sum =
          sorted[i].total_amount +
          sorted[lo].total_amount +
          sorted[hi].total_amount;
        if (Math.abs(sum - target) <= tol) {
          return [sorted[i], sorted[lo], sorted[hi]];
        }
        if (sum < target) lo++;
        else hi--;
      }
    }
  }

  return null;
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
  bucket: "auto_matched" | "amount_mismatch" | "pending_review" | "unmatched" | "ignored";
  /** A persisted, valid user-confirmed link (not simply a suggested match). */
  confirmed?: boolean;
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
 * Reconciliation 2.0 (Global Optimal Hungarian Assignment + Explainable Diff + Full Sorted Combo Match):
 * - Already-confirmed matches are locked first.
 * - Remaining transactions and receipts are globally matched via maximum-weight bipartite assignment
 *   so an earlier mismatch NEVER steals an exact receipt from a later transaction.
 * - Remaining unmatched transactions run full-pool sorted two-pointer 2-sum / 3-sum combo matching.
 */
export function computeTwoWayReconciliation(
  txns: StatementTxn[],
  expenses: Expense[]
): TwoWayReconciliationReport {
  const activeExpenses = expenses.filter(
    (e) => !e.is_deleted && e.status === "confirmed" && e.match_status !== "ignored" && (e.type ?? "expense") !== "transfer"
  );
  const confirmedExpenseIds = new Set<string>();
  const statementResults: ReconciliationCandidate[] = new Array(txns.length);
  const openTxnIndices: number[] = [];

  // Pass 0: Lock user-confirmed matches first
  for (let i = 0; i < txns.length; i++) {
    const txn = txns[i];
    if (txn.match_status === "ignored") {
      statementResults[i] = { txn, bestExpense: null, score: 0, amountDiff: 0, bucket: "ignored" };
      continue;
    }
    if (txn.match_status === "matched" && txn.matched_expense_id) {
      const ids = [...new Set(txn.matched_expense_ids?.length ? txn.matched_expense_ids : [txn.matched_expense_id])];
      const linked = ids.map((id) => activeExpenses.find((e) => e.id === id));
      if (linked.every((e): e is Expense => Boolean(e && compatibleScope(txn, e) && directionMatches(txn, e) && !confirmedExpenseIds.has(e.id)))) {
        for (const e of linked) confirmedExpenseIds.add(e.id);
        const diff = Number(Math.abs(txn.amount - linked.reduce((sum, e) => sum + e.total_amount, 0)).toFixed(2));
        statementResults[i] = {
          txn, bestExpense: linked[0], comboExpenses: linked.length > 1 ? linked : undefined,
          score: txn.match_score ?? 100, amountDiff: diff,
          reasonZh: txn.match_reason || "已确认关联", reasonEn: txn.match_reason || "Confirmed match",
          bucket: "auto_matched", confirmed: true,
        };
        continue;
      }
    }
    openTxnIndices.push(i);
  }

  // Pass 1: Global optimal maximum-weight bipartite assignment over open txns x open expenses
  const openExpenses = activeExpenses.filter((e) => !confirmedExpenseIds.has(e.id));
  const weights: number[][] = openTxnIndices.map((txnIdx) => {
    const txn = txns[txnIdx];
    return openExpenses.map((exp) => {
      const s = scoreReconciliationMatch(txn, exp);
      if (s < 55) return 0;
      const exactBonus = Math.abs(txn.amount - exp.total_amount) < 0.01 ? 10 : 0;
      return s + exactBonus;
    });
  });

  const assignment = solveMaxWeightAssignment(weights);
  const matchedOrSuggestedExpenseIds = new Set<string>(confirmedExpenseIds);

  for (let r = 0; r < openTxnIndices.length; r++) {
    const txnIdx = openTxnIndices[r];
    const txn = txns[txnIdx];
    const colIdx = assignment.get(r);

    if (colIdx !== undefined) {
      const best = openExpenses[colIdx];
      const score = scoreReconciliationMatch(txn, best);
      const diff = Number(Math.abs(txn.amount - best.total_amount).toFixed(2));
      const { reasonZh, reasonEn } = explainMatch(txn, best, diff);
      matchedOrSuggestedExpenseIds.add(best.id);

      const assignedWeight = weights[r][colIdx];
      const ambiguous = weights[r].some((w, c) => c !== colIdx && w > 0 && w >= assignedWeight - 5) ||
        weights.some((row, other) => other !== r && row[colIdx] > 0 && row[colIdx] >= assignedWeight - 5);
      const sameAccount = Boolean(txn.account_id && txn.account_id === best.account_id);
      const bucket: ReconciliationCandidate["bucket"] =
        score >= 80 && diff < 0.01 && sameAccount && !ambiguous
          ? "auto_matched"
          : diff >= 0.01
            ? "amount_mismatch"
            : "pending_review";

      statementResults[txnIdx] = {
        txn,
        bestExpense: best,
        score,
        amountDiff: diff,
        reasonZh: ambiguous ? "存在相近候选，请核对" : reasonZh,
        reasonEn: ambiguous ? "Similar candidates; review required" : reasonEn,
        bucket,
      };
    } else {
      statementResults[txnIdx] = {
        txn,
        bestExpense: null,
        score: 0,
        amountDiff: 0,
        bucket: "unmatched",
      };
    }
  }

  // Pass 2: Deterministic full-pool sorted combo matching (2-sum & 3-sum)
  for (let idx = 0; idx < statementResults.length; idx++) {
    const item = statementResults[idx];
    if (item.bucket !== "unmatched") continue;

    const pool = activeExpenses.filter(
      (e) =>
        !matchedOrSuggestedExpenseIds.has(e.id) &&
        compatibleScope(item.txn, e) && directionMatches(item.txn, e) &&
        Boolean(item.txn.account_id && item.txn.account_id === e.account_id) &&
        dayDiff(item.txn.txn_time, e.transaction_date) <= 1 &&
        e.total_amount > 0 &&
        e.total_amount < item.txn.amount
    );

    const foundCombo = findDeterministicCombo(pool, item.txn.amount);
    if (foundCombo) {
      for (const e of foundCombo) matchedOrSuggestedExpenseIds.add(e.id);
      statementResults[idx] = {
        ...item,
        bestExpense: foundCombo[0],
        comboExpenses: foundCombo,
        score: 78,
        amountDiff: Number(Math.abs(item.txn.amount - foundCombo.reduce((sum, e) => sum + e.total_amount, 0)).toFixed(2)),
        reasonZh: `组合匹配：${foundCombo.length} 张小票合计 = 1 笔账单`,
        reasonEn: `Combo match: ${foundCombo.length} receipts sum to 1 statement txn`,
        bucket: "pending_review",
      };
    }
  }

  // Reverse (ledger-only) detection within statement date window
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
        !matchedOrSuggestedExpenseIds.has(e.id) &&
        (e.type ?? "expense") === "expense" &&
        txns.some((t) => t.match_status !== "ignored" && t.ledger_id === (e.ledger_id ?? "local-default")) &&
        e.transaction_date >= minDate &&
        e.transaction_date <= maxDate
    );
  }

  return { statementResults, ledgerOnlyExpenses };
}
