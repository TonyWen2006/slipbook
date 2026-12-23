export interface BudgetForecast {
  budgetLimit: number;
  rolloverCarry: number;
  effectiveBudget: number;
  spentSoFar: number;
  projectedMonthEnd: number;
  remainingBudget: number;
  safeDailySpendToday: number;
  riskLevel: "low" | "medium" | "high";
  overBy: number;
  daysElapsed: number;
  daysInMonth: number;
}

/**
 * Predictive budget forecast & "How much can I spend today?" calculation:
 * - Projected month-end: P = S / (d + 0.2) * D (0.2 smooths day-1 spikes)
 * - Weekend-weighted safe daily spend: weekdays = R/rem, weekends slightly higher weight
 * - Optional rollover adds unspent balance from previous month
 */
export function computeBudgetForecast(params: {
  monthlyLimit: number;
  spentThisMonth: number;
  previousMonthSpent?: number;
  rolloverEnabled?: boolean;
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
    ((spentSoFar / (daysElapsed + 0.2)) * daysInMonth).toFixed(2)
  );
  const remainingBudget = Number((effectiveBudget - spentSoFar).toFixed(2));

  const dayOfWeek = now.getDay();
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const weekendWeight = 1.2;
  const baseDaily = Math.max(0, remainingBudget) / daysRemaining;
  const safeDailySpendToday = Number(
    (isWeekend ? baseDaily * weekendWeight : baseDaily).toFixed(2)
  );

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
    safeDailySpendToday,
    riskLevel,
    overBy,
    daysElapsed,
    daysInMonth,
  };
}
