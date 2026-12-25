import { netReportingAmount } from "@/lib/ledger-money";
import type { Currency, Expense } from "@/lib/types/expense";

export function localDateISO(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
}

export function spendingTrend(expenses: Expense[], currency: Currency, rates: Record<string, number>, now: Date) {
  const today = localDateISO(now);
  const current = today.slice(0,7);
  const previous = localDateISO(new Date(now.getFullYear(), now.getMonth()-1, 1)).slice(0,7);
  const cutoff = Math.min(now.getDate(), new Date(now.getFullYear(), now.getMonth(), 0).getDate());
  const months = Array.from({length:6}, (_,i) => ({
    month: localDateISO(new Date(now.getFullYear(), now.getMonth()-5+i,1)).slice(0,7), net:0, count:0,
  }));
  const byMonth = new Map(months.map(m => [m.month,m]));
  let comparableCurrent = 0, comparablePrevious = 0, priorCount = 0;
  for (const e of expenses) {
    if (e.is_deleted || e.status !== "confirmed" || e.transaction_date > today ||
      !["expense","refund"].includes(e.type ?? "expense")) continue;
    const key = e.transaction_date.slice(0,7);
    const row = byMonth.get(key);
    if (!row) continue;
    const amount = netReportingAmount(e,currency,rates);
    row.net += amount;
    row.count++;
    if (key === current && Number(e.transaction_date.slice(8,10)) <= cutoff) comparableCurrent += amount;
    if (key === previous && Number(e.transaction_date.slice(8,10)) <= cutoff) {
      comparablePrevious += amount; priorCount++;
    }
  }
  const change = priorCount > 0 && comparablePrevious > 0
    ? Math.round((comparableCurrent-comparablePrevious)/comparablePrevious*100) : null;
  return { months: months.map(m => ({...m, net:Number(m.net.toFixed(2))})), cutoff, change,
    comparableCurrent: Number(comparableCurrent.toFixed(2)), comparablePrevious: Number(comparablePrevious.toFixed(2)) };
}
