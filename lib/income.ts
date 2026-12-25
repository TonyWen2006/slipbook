import type { CategoryRecord, Expense, TransactionType } from "@/lib/types/expense";

export const INCOME_KEYS = ["salary","bonus","freelance","scholarship","allowance","gift","investment","other"] as const;
export type IncomeKey = typeof INCOME_KEYS[number];
export const INCOME_OTHER_ID = "income-other";
const labels = [
  ["工资收入","Salary"],["奖金福利","Bonus"],["兼职收入","Freelance"],["奖学金","Scholarship"],
  ["生活费","Allowance"],["红包与赠予","Gift"],["投资收益","Investment income"],["其他收入","Other income"]
];
export const INCOME_CATEGORIES: CategoryRecord[] = INCOME_KEYS.map((key,i) => ({
  id: "income-"+key, ledger_id: "local-default", parent_id:null, key:"other", name:labels[i][0], name_en:labels[i][1],
  kind:"income", color:"#059669", is_builtin:true,
}));

export function incomeCategoryId(key?: string | null): string {
  return key && INCOME_KEYS.includes(key as IncomeKey) ? "income-"+key : INCOME_OTHER_ID;
}
export function isIncomeCategoryId(id?: string | null): boolean {
  return Boolean(id?.startsWith("income-"));
}

/** Radix emits an empty value when a hidden native select loses its previous option. */
export function safeIncomeCategoryId(id?: string | null): string {
  return isIncomeCategoryId(id) ? id! : INCOME_OTHER_ID;
}
export function incomeCategoryLabel(id: string | undefined, categories: CategoryRecord[], lang: string): string {
  const found=categories.find(c => c.id===id && c.kind==="income") ?? INCOME_CATEGORIES.find(c=>c.id===id);
  if (found) return lang==="en" ? found.name_en : found.name;
  if (id?.startsWith("income-custom:")) {
    try { return decodeURIComponent(id.split(":").slice(2).join(":")); } catch { /* fallback */ }
  }
  return lang==="en" ? "Other income" : "其他收入";
}
export function normalizeCategoryId(type: TransactionType | undefined, category: Expense["category"], requested?: string | null): string {
  if(type==="income") return isIncomeCategoryId(requested) ? requested! : INCOME_OTHER_ID;
  return requested && !isIncomeCategoryId(requested) ? requested : "cat-"+category;
}
export function extractedType(item: {type?: TransactionType; is_refund?: boolean}): TransactionType {
  return item.type && item.type !== "expense" ? item.type : item.is_refund ? "refund" : "expense";
}
/** Conservative statement suggestion; generic transfers between people are not own-account movements. */
export function suggestStatementType(direction: "in" | "out", text: string): TransactionType {
  if (/本人转账|本人賬戶|本人账户|账户互转|账户转账|自有账户|八达通充值|八達通增值|own account|internal transfer|octopus top.?up/i.test(text)) return "transfer";
  if (direction==="in" && /退款|退货|退貨|退回款|refund|reversal/i.test(text)) return "refund";
  return direction==="in" ? "income" : "expense";
}
export function suggestIncomeKey(text: string): IncomeKey {
  if (/奖学金|獎學金|scholarship/i.test(text)) return "scholarship";
  if (/兼职|兼職|freelanc|part.time/i.test(text)) return "freelance";
  if (/奖金|獎金|bonus/i.test(text)) return "bonus";
  if (/工资|工資|薪水|salary|payroll|wages/i.test(text)) return "salary";
  if (/生活费|生活費|allowance/i.test(text)) return "allowance";
  if (/红包|紅包|赠予|贈予|gift/i.test(text)) return "gift";
  if (/利息|股息|分红|分紅|dividend|interest income/i.test(text)) return "investment";
  return "other";
}

/** Confirmed transfers must name both accounts; drafts can be completed later. */
export function validateConfirmedTransfer(input: Pick<Expense,"type"|"status"|"account_id"|"to_account_id">): void {
  if(input.type==="transfer" && input.status==="confirmed" &&
    (!input.account_id || !input.to_account_id || input.account_id===input.to_account_id)) {
    throw new Error("Transfer requires two different accounts");
  }
}
