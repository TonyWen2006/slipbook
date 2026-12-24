import { convertAmount, FALLBACK_RATES } from "@/lib/exchange-rates";
import { getNetSpendingContribution, type Currency, type Expense } from "@/lib/types/expense";

export type FxSnapshot = Pick<Expense, "base_currency" | "base_amount" | "fx_rate" | "fx_rate_date">;

export function createFxSnapshot(amount: number, currency: Currency, base: Currency, rates: Record<string, number>, date?: string): FxSnapshot {
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid transaction amount");
  const rate = currency === base ? 1 : (rates[base] ?? FALLBACK_RATES[base]) / (rates[currency] ?? FALLBACK_RATES[currency]);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("Invalid exchange rate");
  return { base_currency: base, base_amount: Number((amount * rate).toFixed(2)), fx_rate: rate, fx_rate_date: date };
}

/** Legacy base amounts have no recorded currency; never relabel them as a new base. */
export function reportingAmount(e: Pick<Expense, "currency" | "total_amount" | "base_amount" | "base_currency">, base: Currency, rates = FALLBACK_RATES): number {
  if (e.currency === base) return e.total_amount;
  if (e.base_currency === base && e.base_amount !== undefined && Number.isFinite(e.base_amount)) return e.base_amount;
  return convertAmount(e.total_amount, e.currency, base, rates);
}

export function netReportingAmount(e: Expense, base: Currency, rates = FALLBACK_RATES): number {
  if (e.status !== "confirmed" || e.is_deleted) return 0;
  return getNetSpendingContribution({ type: e.type, total_amount: reportingAmount(e, base, rates) });
}

/** Allocate a two-decimal total without dropping rounding remainders. */
export function allocateAmount(total: number, weights: number[]): number[] {
  if (!Number.isFinite(total) || total < 0 || !weights.length || weights.some(w => !Number.isFinite(w) || w < 0)) throw new Error("Invalid split");
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new Error("Split items must have positive amounts");
  const cents = Math.round(total * 100);
  const raw = weights.map(w => cents * w / sum);
  const parts = raw.map(Math.floor);
  const order = raw.map((v, i) => ({i, remainder: v - parts[i]})).sort((a, b) => b.remainder - a.remainder);
  let remaining = cents - parts.reduce((a,b) => a+b, 0);
  for (let i = 0; remaining > 0; i++, remaining--) parts[order[i % order.length].i]++;
  return parts.map(v => v / 100);
}

/** Income and spending are separate flows; refunds reduce spending, transfers are neutral. */
export function summarizeCashFlow(expenses: Expense[], base: Currency, rates = FALLBACK_RATES) {
  let income=0, spending=0;
  for(const e of expenses) {
    if(e.status!=="confirmed" || e.is_deleted) continue;
    if(e.type==="income") income+=reportingAmount(e,base,rates);
    else spending+=netReportingAmount(e,base,rates);
  }
  const round=(v:number)=>Number(v.toFixed(2));
  return {income:round(income),spending:round(spending),balance:round(income-spending)};
}
