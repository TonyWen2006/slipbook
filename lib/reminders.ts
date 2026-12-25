import type { Account, Expense } from "@/lib/types/expense";
import { formatMoney } from "@/lib/types/expense";
import { addMonthsISO, detectSubscriptions, upcomingSubscriptions } from "@/lib/subscriptions";
import type { CalendarReminderEvent } from "@/lib/ics-export";

export function isValidReminderDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A marked warranty without a recorded duration has no knowable expiry. */
export function warrantyExpiry(expense: Pick<Expense,"is_warranty"|"warranty_months"|"transaction_date">): string | undefined {
  const months = expense.warranty_months;
  if (!expense.is_warranty || !Number.isInteger(months) || !months || months < 1 || months > 120 || !isValidReminderDate(expense.transaction_date)) return undefined;
  return addMonthsISO(expense.transaction_date, months);
}

/** Only explicit payment dates and confirmed, user-marked records produce reminders. */
export function buildUpcomingReminders({ accounts, expenses, ledgerId, today, lang }: {
  accounts: Account[]; expenses: Expense[]; ledgerId: string; today: string; lang: string;
}): CalendarReminderEvent[] {
  if (!isValidReminderDate(today) || ledgerId === "sandbox") return [];
  const en = lang === "en";
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 45);
  const through = end.toISOString().slice(0, 10);
  const inRange = (d: unknown): d is string => isValidReminderDate(d) && d >= today && d <= through;
  const list: CalendarReminderEvent[] = [];
  for (const account of accounts) {
    // Legacy due_day=25 was seeded, not verified. Never use it to generate an event.
    const date = account.payment_due_date;
    if (account.ledger_id !== ledgerId || account.archived || account.type !== "credit" || !inRange(date)) continue;
    list.push({ uid:`due-${account.id}-${date}`, title:`${account.name} ${en?"Payment due":"信用卡还款日"}`, description:en?"Payment date entered by you; check the actual statement and clear after payment.":"你手动填写的账单还款日；请核对真实账单，还款后清除或更新。", dateISO:date });
  }
  const confirmed = expenses.filter(e => !e.is_deleted && e.status === "confirmed" && (e.ledger_id ?? "local-default") === ledgerId && (e.type ?? "expense") === "expense" && isValidReminderDate(e.transaction_date) && e.transaction_date <= today && e.total_amount > 0 && !e.tags?.includes("sample"));
  // A detected pattern alone is not a subscription confirmation. Only explicitly marked recurring entries qualify.
  for (const s of upcomingSubscriptions(detectSubscriptions(confirmed, today), today, through).filter(s => s.manual)) {
    list.push({uid:`sub-${s.id}-${s.next_expected_date}`, title:`${s.merchant_name} ${en?"Expected renewal":"预计扣款"} (${formatMoney(s.average_amount,s.currency)})`, description:en?"Estimate based on a confirmed transaction you marked recurring; not a verified upcoming charge.":"来自你标记为周期扣款的已确认账单，日期及金额为预计值，并非已确认扣款。", dateISO:s.next_expected_date});
  }
  for (const e of confirmed) {
    const months = e.warranty_months;
    const date = warrantyExpiry(e);
    if (!inRange(date)) continue;
    list.push({uid:`warranty-${e.id}`,title:`${e.merchant_name} ${en?"Estimated warranty end":"预计保修到期"}`,description:en?`Based on purchase ${e.transaction_date} and recorded ${months}-month warranty.`:`根据购买日期 ${e.transaction_date} 及已记录的 ${months} 个月保修期计算。`,dateISO:date});
  }
  return list.sort((a,b)=>a.dateISO.localeCompare(b.dateISO)||a.uid.localeCompare(b.uid)).slice(0,6);
}
