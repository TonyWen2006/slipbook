import type { ExpenseCategory, RuleRecord } from "@/lib/types/expense";

export interface RuleCandidate {
  merchant_name: string;
  total_amount: number;
  account_id?: string;
  category: ExpenseCategory;
  subcategory_id?: string | null;
  tags: string[];
}

export interface RuleApplicationResult {
  category: ExpenseCategory;
  subcategory_id?: string | null;
  account_id?: string;
  tags: string[];
  matchedRuleId: string | null;
  matchedRuleName: string | null;
}

/**
 * Applies enabled rules in ascending priority order (first-match-wins).
 */
export function applyRules(
  candidate: RuleCandidate,
  rules: RuleRecord[]
): RuleApplicationResult {
  const sorted = [...rules]
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority);

  const merchantLower = candidate.merchant_name.trim().toLowerCase();

  for (const rule of sorted) {
    const { when, then } = rule;

    if (
      when.merchantContains &&
      !merchantLower.includes(when.merchantContains.trim().toLowerCase())
    ) {
      continue;
    }
    if (
      when.amountMin !== undefined &&
      candidate.total_amount < when.amountMin
    ) {
      continue;
    }
    if (
      when.amountMax !== undefined &&
      candidate.total_amount > when.amountMax
    ) {
      continue;
    }
    if (when.accountId && candidate.account_id !== when.accountId) {
      continue;
    }

    const mergedTags = Array.from(
      new Set([...(candidate.tags || []), ...(then.addTags || [])])
    );

    return {
      category: then.category ?? candidate.category,
      subcategory_id: then.subcategoryId ?? candidate.subcategory_id ?? null,
      account_id: then.accountId ?? candidate.account_id,
      tags: mergedTags,
      matchedRuleId: rule.id,
      matchedRuleName: rule.name,
    };
  }

  return {
    category: candidate.category,
    subcategory_id: candidate.subcategory_id ?? null,
    account_id: candidate.account_id,
    tags: candidate.tags,
    matchedRuleId: null,
    matchedRuleName: null,
  };
}

const CORRECTION_KEY = "rt_rule_learning_counts_v2";

/**
 * Tracks manual category overrides per merchant.
 * Returns true on the 3rd consistent override so UI can offer "Always apply this rule?".
 */
export function recordManualCategoryOverride(
  merchantName: string,
  category: ExpenseCategory
): boolean {
  if (typeof window === "undefined" || !merchantName.trim()) return false;
  try {
    const raw = localStorage.getItem(CORRECTION_KEY);
    const map: Record<string, { category: string; count: number }> = raw
      ? JSON.parse(raw)
      : {};
    const key = merchantName.trim().toLowerCase();
    const prev = map[key];
    if (prev && prev.category === category) {
      prev.count += 1;
      map[key] = prev;
    } else {
      map[key] = { category, count: 1 };
    }
    localStorage.setItem(CORRECTION_KEY, JSON.stringify(map));
    return map[key].count === 3;
  } catch {
    return false;
  }
}
