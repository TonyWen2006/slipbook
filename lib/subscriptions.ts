import type { Currency, Expense, ExpenseCategory } from "@/lib/types/expense";

export interface DetectedSubscription {
  id: string;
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
 * - Same normalized merchant, ledger, account, currency and category
 * - Amount variance < 5%
 * - Every interval between 26–34 days (monthly) or 350–380 days (yearly)
 * Also includes any expense explicitly flagged `is_recurring = true`.
 */
export function detectSubscriptions(
  expenses: Expense[],
  today?: string,
): DetectedSubscription[] {
  const active = expenses.filter(e => !e.is_deleted && e.status === "confirmed" &&
    (e.type ?? "expense") === "expense" && e.total_amount > 0 && Number.isFinite(e.total_amount) &&
    /^\d{4}-\d{2}-\d{2}$/.test(e.transaction_date) && (!today || e.transaction_date <= today));
  const byMerchant = new Map<string, Expense[]>();

  for (const e of active) {
    const merchant = e.merchant_name.trim().toLowerCase();
    if (!merchant) continue;
    const key = JSON.stringify([e.user_id, e.ledger_id ?? "local-default", e.account_id ?? "", merchant, e.currency, e.category]);
    const arr = byMerchant.get(key) ?? [];
    arr.push(e);
    byMerchant.set(key, arr);
  }

  const results: DetectedSubscription[] = [];

  for (const [key, list] of byMerchant.entries()) {
    const sorted = [...list].sort((a, b) =>
      a.transaction_date.localeCompare(b.transaction_date)
    );
    const hasManual = sorted.some((e) => e.is_recurring);

    if (sorted.length === 1 && hasManual) {
      const only = sorted[0];
      results.push({
        id: encodeURIComponent(key),
        merchant_name: only.merchant_name,
        category: only.category,
        average_amount: only.total_amount,
        currency: only.currency,
        cadence: "monthly",
        last_date: only.transaction_date,
        next_expected_date: addMonthsISO(only.transaction_date, 1),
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
      gaps.push(days);
    }

    if (gaps.length === 0 && !hasManual) continue;

    const isMonthly = gaps.length > 0 && gaps.every(g => g >= 26 && g <= 34);
    const isYearly = gaps.length > 0 && gaps.every(g => g >= 350 && g <= 380);

    const inferred = withinFivePct && (isMonthly || isYearly);
    if (inferred || hasManual) {
      const latest = inferred ? sorted[sorted.length - 1] : sorted.filter(e => e.is_recurring).at(-1)!;
      const cadence: "monthly" | "yearly" = inferred && isYearly ? "yearly" : "monthly";
      results.push({
        id: encodeURIComponent(key),
        merchant_name: latest.merchant_name,
        category: latest.category,
        average_amount: Number((inferred ? mean : latest.total_amount).toFixed(2)),
        currency: latest.currency,
        cadence,
        last_date: latest.transaction_date,
        next_expected_date: addMonthsISO(
          latest.transaction_date,
          cadence === "yearly" ? 12 : 1
        ),
        occurrences: inferred ? sorted.length : sorted.filter(e => e.is_recurring).length,
        manual: hasManual,
      });
    }
  }

  return results.sort((a, b) =>
    a.next_expected_date.localeCompare(b.next_expected_date)
  );
}

export function addMonthsISO(dateStr: string, months: number): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth()+1,0)).getUTCDate();
  target.setUTCDate(Math.min(day,lastDay));
  return target.toISOString().slice(0,10);
}

export function upcomingSubscriptions(subs: DetectedSubscription[], today: string, through?: string): DetectedSubscription[] {
  return subs.filter(s => s.next_expected_date >= today && (!through || s.next_expected_date <= through));
}
