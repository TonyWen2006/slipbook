import { z } from "zod";

export const EXPENSE_CATEGORIES = [
  "food",
  "transport",
  "shopping",
  "utilities",
  "entertainment",
  "housing",
  "health",
  "other",
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export type TransactionType = "expense" | "income" | "transfer" | "refund";

export type AccountType = "cash" | "bank" | "credit" | "ewallet";

export const CURRENCIES = ["HKD", "CNY", "USD", "JPY", "EUR", "GBP"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const CURRENCY_SYMBOLS: Record<Currency, string> = {
  HKD: "HK$",
  CNY: "¥",
  USD: "$",
  JPY: "¥",
  EUR: "€",
  GBP: "£",
};

export const CATEGORY_COLORS: Record<ExpenseCategory, string> = {
  food: "#f97316",
  shopping: "#6366f1",
  transport: "#0ea5e9",
  utilities: "#eab308",
  entertainment: "#ec4899",
  housing: "#10b981",
  health: "#14b8a6",
  other: "#64748b",
};

export const CATEGORY_BADGE_STYLES: Record<ExpenseCategory, string> = {
  food: "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-900",
  shopping:
    "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-900",
  transport:
    "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900",
  utilities:
    "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900",
  entertainment:
    "bg-pink-50 text-pink-700 border-pink-200 dark:bg-pink-950/40 dark:text-pink-300 dark:border-pink-900",
  housing:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900",
  health:
    "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-900",
  other:
    "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:border-slate-700",
};

export interface Account {
  id: string;
  ledger_id: string;
  name: string;
  type: AccountType;
  currency: Currency;
  opening_balance: number;
  statement_day?: number;
  due_day?: number;
  payment_due_date?: string; // Exact due date explicitly entered from a real statement.
  archived: boolean;
  created_at: string;
}

export interface CategoryRecord {
  id: string;
  ledger_id: string;
  parent_id: string | null; // null = top-level category (matches ExpenseCategory key)
  key: ExpenseCategory; // parent ExpenseCategory for color & legacy compatibility
  name: string;
  name_en: string;
  kind: "expense" | "income";
  color: string;
  is_builtin: boolean;
  archived?: boolean;
}

export const ExpenseItemSchema = z.object({
  name: z.string().trim().min(1),
  quantity: z.coerce.number().finite().positive().default(1),
  unit_price: z.coerce.number().finite().min(0).default(0),
  total_price: z.coerce.number().finite().min(0).default(0),
});

export type ExpenseItem = z.infer<typeof ExpenseItemSchema>;

export type SyncStatus = "local_only" | "pending" | "synced" | "pending_extract";

export interface Expense {
  id: string;
  ledger_id?: string;
  user_id: string;
  type?: TransactionType; // defaults to "expense"
  account_id?: string;
  to_account_id?: string | null; // for type === "transfer"
  parent_id?: string | null; // for type === "refund"
  merchant_name: string;
  transaction_date: string; // YYYY-MM-DD
  total_amount: number; // positive; refunds are subtracted in net spend
  currency: Currency;
  fx_rate?: number; // locked FX rate to primary currency at entry time
  base_amount?: number; // locked converted amount in primary currency
  base_currency?: Currency; // absent on legacy records; never infer from current settings
  fx_rate_date?: string;
  category: ExpenseCategory;
  category_id?: string;
  subcategory_id?: string | null;
  items: ExpenseItem[];
  notes: string;
  tags: string[];
  receipt_image_path: string | null;
  local_image_id?: string | null;
  image_hash?: string | null;
  perceptual_hash?: string | null;
  match_status?: "unmatched" | "matched" | "ignored";
  import_batch_id?: string | null;
  is_warranty?: boolean;
  warranty_months?: number;
  is_recurring?: boolean;
  status: "draft" | "confirmed";
  sync_status: SyncStatus;
  is_deleted?: boolean;
  version?: number;
  sync_base_version?: number; // version last successfully read from server
  sync_base_updated_at?: string;
  created_at: string;
  updated_at: string;
}

export type ExpenseInput = Omit<
  Expense,
  "id" | "user_id" | "created_at" | "updated_at" | "sync_status" | "is_deleted"
>;

export interface StatementTxn {
  id: string;
  ledger_id: string;
  account_id: string;
  txn_time: string; // YYYY-MM-DD or ISO
  merchant: string;
  amount: number;
  currency: Currency;
  direction: "out" | "in";
  source: "alipay" | "wechat" | "bank_csv" | "manual";
  external_id: string;
  matched_expense_id?: string | null;
  matched_expense_ids?: string[];
  match_reason?: string;
  match_score?: number;
  match_status: "unmatched" | "matched" | "pending" | "ignored";
  import_batch_id: string;
  raw_note?: string;
  suggested_type?: TransactionType;
  created_at: string;
}

export interface RuleRecord {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  when: {
    merchantContains?: string;
    amountMin?: number;
    amountMax?: number;
    accountId?: string;
  };
  then: {
    category?: ExpenseCategory;
    subcategoryId?: string;
    addTags?: string[];
    accountId?: string;
  };
  created_at: string;
}

export interface BudgetRecord {
  id: string; // "total" or ExpenseCategory
  category: "total" | ExpenseCategory;
  monthly_limit: number;
  currency: Currency;
  rollover?: boolean;
  updated_at: string;
}

export interface DigestReport {
  id: string;
  period_type: "weekly" | "monthly";
  period_label: string;
  summary_json: string;
  insight_text: string;
  created_at: string;
}

export interface ExtractionCacheEntry {
  key: string; // sha256:promptVersion
  prompt_version: string;
  result_json: string;
  created_at: string;
}

export interface MonthlyClosure {
  month: string; // YYYY-MM (primary key)
  total_count: number;
  matched_count: number;
  missing_receipt_count: number;
  missing_receipt_amount: number;
  evidence_coverage_pct: number;
  currency: Currency;
  unresolved_ids: string[];
  notes?: string;
  closed_at: string;
}

export interface SyncConflict {
  id: string;
  expense_id: string;
  local_snapshot: Expense;
  remote_snapshot: Expense;
  reason: string;
  detected_at: string;
}

export const ReceiptExtractionSchema = z.object({
  merchant_name: z.string().trim().default(""),
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .or(z.literal(""))
    .default(""),
  total_amount: z.coerce.number().finite().min(0).default(0),
  subtotal: z.coerce.number().finite().min(0).optional(),
  discount: z.coerce.number().finite().min(0).optional(),
  service_charge: z.coerce.number().finite().min(0).optional(),
  tax: z.coerce.number().finite().min(0).optional(),
  tip: z.coerce.number().finite().min(0).optional(),
  currency: z.enum(CURRENCIES).catch("HKD").default("HKD"),
  category: z.enum(EXPENSE_CATEGORIES).catch("other").default("other"),
  items: z.array(ExpenseItemSchema).default([]),
  type: z.enum(["expense","income","refund","transfer"]).optional(),
  statement_account: z.enum(["octopus","alipay","wechat","bank","credit","cash","unknown"]).optional(),
  statement_direction: z.enum(["in","out","unknown"]).optional(),
  income_category: z.enum(["salary","bonus","freelance","scholarship","allowance","gift","investment","other"]).optional(),
  is_refund: z.boolean().catch(false).default(false),
  is_warranty: z.boolean().catch(false).default(false),
  warranty_months: z.coerce.number().int().min(0).max(120).catch(0).default(0),
  confidence: z.enum(["high", "medium", "low"]).catch("medium").default("medium"),
  uncertain_fields: z.array(z.string()).default([]),
});

export type ReceiptExtractionResult = z.infer<typeof ReceiptExtractionSchema>;

export const BatchReceiptExtractionSchema = z.object({
  expenses: z.array(ReceiptExtractionSchema).default([]),
});

export type BatchReceiptExtractionResult = z.infer<
  typeof BatchReceiptExtractionSchema
>;

export function getCurrencySymbol(currency: string): string {
  if (currency in CURRENCY_SYMBOLS) {
    return CURRENCY_SYMBOLS[currency as Currency];
  }
  return `${currency} `;
}

export function formatMoney(
  amount: number,
  currency: string = "HKD",
  locale: string = "zh-HK"
): string {
  const num = Number.isFinite(amount) ? amount : 0;
  return `${getCurrencySymbol(currency)}${num.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function getTodayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Signed contribution to net spending:
 * - expense: +amount
 * - refund:  -amount
 * - income / transfer: 0 (excluded from spending)
 */
export function getNetSpendingContribution(
  e: Pick<Expense, "type" | "total_amount">
): number {
  const t = e.type ?? "expense";
  if (t === "expense") return Math.abs(e.total_amount);
  if (t === "refund") return -Math.abs(e.total_amount);
  return 0;
}
