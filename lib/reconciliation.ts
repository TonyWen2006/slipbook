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

  if(rows>cols){
    const transposed=Array.from({length:cols},(_,c)=>weights.map(row=>row[c]));
    return new Map([...solveMaxWeightAssignment(transposed)].map(([c,r])=>[r,c]));
  }
  let maxW = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      if (weights[i][j] > maxW) maxW = weights[i][j];
    }
  }
  if (maxW <= 0) return new Map();

  // Rectangular Hungarian avoids padding a small statement to the number of receipts.
  const u = new Array<number>(rows + 1).fill(0);
  const v = new Array<number>(cols + 1).fill(0);
  const p = new Array<number>(cols + 1).fill(0);
  const way = new Array<number>(cols + 1).fill(0);

  for (let i = 1; i <= rows; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(cols + 1).fill(Infinity);
    const used = new Array<boolean>(cols + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= cols; j++) {
        if (!used[j]) {
          const cur = maxW - weights[i0-1][j-1] - u[i0] - v[j];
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
      for (let j = 0; j <= cols; j++) {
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

/** Index actual candidate dates. A transaction only scores receipts within ±7 days. */
function indexExpenseDays(expenses:Expense[]) {
  const byDay=new Map<number,Expense[]>();
  for(const e of expenses){const day=Date.parse(e.transaction_date.slice(0,10));if(!Number.isFinite(day))continue;const list=byDay.get(day)??[];list.push(e);byDay.set(day,list);}
  return (date:string, radius:number):Expense[]=>{
    const day=Date.parse(date.slice(0,10));if(!Number.isFinite(day))return [];
    const result:Expense[]=[];for(let delta=-radius;delta<=radius;delta++)result.push(...(byDay.get(day+delta*86_400_000)??[]));return result;
  };
}

/** Solve disjoint connected components independently; no positive edge crosses components,
 * so the maximum total weight is identical to one global dense assignment. */
function assignSparse(weights:Map<number,number>[], reverse:Map<number,Set<number>>):Map<number,number> {
  const result=new Map<number,number>(),seen=new Set<number>();
  for(let start=0;start<weights.length;start++){
    if(seen.has(start)||!weights[start].size)continue;
    const rows=[start],cols=new Set<number>();seen.add(start);
    for(let i=0;i<rows.length;i++)for(const col of weights[rows[i]].keys()){
      if(cols.has(col))continue;cols.add(col);
      for(const row of reverse.get(col)??[])if(!seen.has(row)){seen.add(row);rows.push(row);}
    }
    rows.sort((a,b)=>a-b);const columns=[...cols].sort((a,b)=>a-b);
    const local=solveMaxWeightAssignment(rows.map(row=>columns.map(col=>weights[row].get(col)??0)));
    for(const [r,c] of local)result.set(rows[r],columns[c]);
  }
  return result;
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
  const expensesById = new Map(activeExpenses.map(e=>[e.id,e]));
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
      const linked = ids.map((id) => expensesById.get(id));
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
  const openExpenseIndices = new Map(openExpenses.map((e,i)=>[e.id,i]));
  const getOpenCandidates = indexExpenseDays(openExpenses);
  const reverse = new Map<number,Set<number>>();
  const weights: Map<number,number>[] = openTxnIndices.map((txnIdx,row) => {
    const txn = txns[txnIdx];
    const edges=new Map<number,number>();
    for(const exp of getOpenCandidates(txn.txn_time,7)) {
      const s = scoreReconciliationMatch(txn, exp);
      if (s < 55) continue;
      const exactBonus = Math.abs(txn.amount - exp.total_amount) < 0.01 ? 10 : 0;
      const col=openExpenseIndices.get(exp.id)!;edges.set(col,s+exactBonus);
      const refs=reverse.get(col)??new Set<number>();refs.add(row);reverse.set(col,refs);
    }
    return edges;
  });

  const assignment = assignSparse(weights,reverse);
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

      const assignedWeight = weights[r].get(colIdx)!;
      const ambiguous = [...weights[r]].some(([c,w]) => c !== colIdx && w >= assignedWeight - 5) ||
        [...(reverse.get(colIdx)??[])].some(other => other !== r && (weights[other].get(colIdx)??0) >= assignedWeight - 5);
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

    const pool = getOpenCandidates(item.txn.txn_time,1).filter(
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
