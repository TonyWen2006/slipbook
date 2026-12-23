import type { Currency, Expense, ExpenseCategory } from "@/lib/types/expense";

export interface DetectedSubscription {
  merchant_name: string;
  category: ExpenseCategory;
  average_amount: number;
  currency: Currency;
  cadence: "monthly" | "yearly";
  last_date: string;
  next_expected_date: string;
  occurrences: number;
  manual: boolean;
}

/**
 * Deterministic rule-based recurring subscription detector:
 * - Same normalized merchant name
 * - Amount variance < 5%
 * - Median interval between 26–34 days (monthly) or 350–380 days (yearly)
 * Also includes any expense explicitly flagged `is_recurring = true`.
 */
export function detectSubscriptions(
  expenses: Expense[]
): DetectedSubscription[] {
  const active = expenses.filter((e) => !e.is_deleted);
  const byMerchant = new Map<string, Expense[]>();

  for (const e of active) {
    const key = e.merchant_name.trim().toLowerCase();
    if (!key) continue;
    const arr = byMerchant.get(key) ?? [];
    arr.push(e);
    byMerchant.set(key, arr);
  }

  const results: DetectedSubscription[] = [];

  for (const [, list] of byMerchant.entries()) {
    const sorted = [...list].sort((a, b) =>
      a.transaction_date.localeCompare(b.transaction_date)
    );
    const hasManual = sorted.some((e) => e.is_recurring);

    if (sorted.length === 1 && hasManual) {
      const only = sorted[0];
      results.push({
        merchant_name: only.merchant_name,
        category: only.category,
        average_amount: only.total_amount,
        currency: only.currency,
        cadence: "monthly",
        last_date: only.transaction_date,
        next_expected_date: addDaysISO(only.transaction_date, 30),
        occurrences: 1,
        manual: true,
      });
      continue;
    }

    if (sorted.length < 2) continue;

    // Check amount consistency (< 5% deviation from mean)
    const mean =
      sorted.reduce((s, e) => s + e.total_amount, 0) / sorted.length;
    const withinFivePct = sorted.every(
      (e) => mean > 0 && Math.abs(e.total_amount - mean) / mean <= 0.05
    );

    // Compute day gaps between consecutive occurrences
    const gaps: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const d1 = new Date(sorted[i - 1].transaction_date).getTime();
      const d2 = new Date(sorted[i].transaction_date).getTime();
      const days = Math.round((d2 - d1) / (1000 * 60 * 60 * 24));
      if (days > 0) gaps.push(days);
    }

    if (gaps.length === 0 && !hasManual) continue;

    const avgGap =
      gaps.length > 0 ? gaps.reduce((s, g) => s + g, 0) / gaps.length : 30;
    const isMonthly = avgGap >= 26 && avgGap <= 34;
    const isYearly = avgGap >= 350 && avgGap <= 380;

    if ((withinFivePct && (isMonthly || isYearly)) || hasManual) {
      const latest = sorted[sorted.length - 1];
      const cadence: "monthly" | "yearly" = isYearly ? "yearly" : "monthly";
      results.push({
        merchant_name: latest.merchant_name,
        category: latest.category,
        average_amount: Number(mean.toFixed(2)),
        currency: latest.currency,
        cadence,
        last_date: latest.transaction_date,
        next_expected_date: addDaysISO(
          latest.transaction_date,
          cadence === "yearly" ? 365 : 30
        ),
        occurrences: sorted.length,
        manual: hasManual,
      });
    }
  }

  return results.sort((a, b) =>
    a.next_expected_date.localeCompare(b.next_expected_date)
  );
}

function addDaysISO(dateStr: string, days: number): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
