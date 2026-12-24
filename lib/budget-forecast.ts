export interface BudgetForecast {
  budgetLimit: number;
  rolloverCarry: number;
  effectiveBudget: number;
  spentSoFar: number;
  projectedMonthEnd: number;
  remainingBudget: number;
  upcomingReserved: number;
  flexibleRemaining: number;
  safeDailySpendToday: number;
  riskLevel: "low" | "medium" | "high";
  overBy: number;
  daysElapsed: number;
  daysInMonth: number;
}

/**
 * Predictive budget forecast & "How much can I spend today?" calculation:
 * - Projected month-end: elapsed-day run rate, bounded below by actuals + expected charges
 * - Remaining daily allowance distributes unreserved funds across remaining days
 * - Optional rollover adds unspent balance from previous month
 */
export function computeBudgetForecast(params: {
  monthlyLimit: number;
  spentThisMonth: number;
  previousMonthSpent?: number;
  rolloverEnabled?: boolean;
  upcomingCharges?: number;
  now?: Date;
}): BudgetForecast {
  const now = params.now ?? new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysElapsed = Math.max(1, now.getDate());
  const daysRemaining = Math.max(1, daysInMonth - daysElapsed + 1);

  const rolloverCarry =
    params.rolloverEnabled && params.previousMonthSpent !== undefined
      ? Math.max(0, Number((params.monthlyLimit - params.previousMonthSpent).toFixed(2)))
      : 0;

  const effectiveBudget = Number((params.monthlyLimit + rolloverCarry).toFixed(2));
  const spentSoFar = Math.max(0, Number(params.spentThisMonth.toFixed(2)));
  const projectedMonthEnd = Number(
    Math.max(spentSoFar, spentSoFar / daysElapsed * daysInMonth, spentSoFar + (params.upcomingCharges ?? 0)).toFixed(2)
  );
  const remainingBudget = Number((effectiveBudget - spentSoFar).toFixed(2));

  const upcomingReserved = Math.max(0, Number((params.upcomingCharges ?? 0).toFixed(2)));
  const flexibleRemaining = Number((remainingBudget - upcomingReserved).toFixed(2));
  const safeDailySpendToday = Math.floor(Math.max(0, flexibleRemaining) * 100 / daysRemaining) / 100;

  const ratio = effectiveBudget > 0 ? projectedMonthEnd / effectiveBudget : 0;
  const riskLevel: "low" | "medium" | "high" =
    ratio > 1.15 ? "high" : ratio > 0.95 ? "medium" : "low";
  const overBy = Math.max(0, Number((projectedMonthEnd - effectiveBudget).toFixed(2)));

  return {
    budgetLimit: params.monthlyLimit,
    rolloverCarry,
    effectiveBudget,
    spentSoFar,
    projectedMonthEnd,
    remainingBudget,
    upcomingReserved,
    flexibleRemaining,
    safeDailySpendToday,
    riskLevel,
    overBy,
    daysElapsed,
    daysInMonth,
  };
}
