"use client";

import { db, ensureSeedData, localCreateBatchExpenses } from "@/lib/db/dexie";
import { setSandboxFlag } from "@/lib/onboarding";

export const SANDBOX_LEDGER_ID = "sandbox";
export const REAL_LEDGER_ID = "local-default";

function daysAgoISO(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return d.toISOString().slice(0, 10);
}

/**
 * Seeds 8 realistic sample transactions strictly inside the isolated "sandbox" ledger
 * so real user books ("local-default") are NEVER polluted.
 */
export async function seedSampleExpenses(): Promise<void> {
  await ensureSeedData();

  const existingSandboxCount = await db.expenses
    .filter((e) => !e.is_deleted && e.ledger_id === SANDBOX_LEDGER_ID)
    .count();

  if (existingSandboxCount > 0) {
    setSandboxFlag(true);
    return;
  }

  await localCreateBatchExpenses(
    [
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "expense",
        account_id: "acc-octopus",
        merchant_name: "香港麥當勞",
        transaction_date: daysAgoISO(0),
        total_amount: 58,
        currency: "HKD",
        category: "food",
        subcategory_id: "cat-food-takeout",
        items: [
          { name: "板燒雞腿包套餐", quantity: 1, unit_price: 46, total_price: 46 },
          { name: "美式咖啡", quantity: 1, unit_price: 12, total_price: 12 },
        ],
        notes: "沙盒示例账单",
        tags: ["sample"],
        status: "confirmed",
      },
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "expense",
        account_id: "acc-octopus",
        merchant_name: "百佳超市 PARKnSHOP",
        transaction_date: daysAgoISO(1),
        total_amount: 126.5,
        currency: "HKD",
        category: "shopping",
        subcategory_id: "cat-shopping-grocery",
        items: [
          { name: "维记鲜牛奶 946ml", quantity: 2, unit_price: 24.5, total_price: 49 },
          { name: "鸡蛋 12只装", quantity: 1, unit_price: 32.5, total_price: 32.5 },
          { name: "水果拼盘", quantity: 1, unit_price: 45, total_price: 45 },
        ],
        notes: "",
        tags: ["sample"],
        status: "confirmed",
      },
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Starbucks",
        transaction_date: daysAgoISO(2),
        total_amount: 42,
        currency: "HKD",
        category: "food",
        subcategory_id: "cat-food-coffee",
        items: [{ name: "Iced Latte", quantity: 1, unit_price: 42, total_price: 42 }],
        notes: "",
        tags: ["sample", "reimburse"],
        status: "confirmed",
      },
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "expense",
        account_id: "acc-octopus",
        merchant_name: "港铁 MTR",
        transaction_date: daysAgoISO(2),
        total_amount: 24.8,
        currency: "HKD",
        category: "transport",
        subcategory_id: "cat-transport-transit",
        items: [],
        notes: "",
        tags: ["sample"],
        status: "confirmed",
      },
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Apple Store",
        transaction_date: daysAgoISO(5),
        total_amount: 1399,
        currency: "HKD",
        category: "shopping",
        subcategory_id: "cat-shopping-tech",
        items: [{ name: "AirPods 4", quantity: 1, unit_price: 1399, total_price: 1399 }],
        notes: "电子产品保修示例",
        tags: ["sample"],
        is_warranty: true,
        warranty_months: 12,
        status: "confirmed",
      },
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Netflix",
        transaction_date: daysAgoISO(3),
        total_amount: 78,
        currency: "HKD",
        category: "entertainment",
        items: [],
        notes: "",
        tags: ["sample"],
        is_recurring: true,
        status: "confirmed",
      },
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "expense",
        account_id: "acc-alipay",
        merchant_name: "遇见小面",
        transaction_date: daysAgoISO(4),
        total_amount: 68,
        currency: "CNY",
        category: "food",
        subcategory_id: "cat-food-dining",
        items: [],
        notes: "",
        tags: ["sample"],
        status: "confirmed",
      },
      {
        ledger_id: SANDBOX_LEDGER_ID,
        type: "refund",
        account_id: "acc-octopus",
        merchant_name: "百佳超市 (退款)",
        transaction_date: daysAgoISO(1),
        total_amount: 24.5,
        currency: "HKD",
        category: "shopping",
        items: [],
        notes: "多刷一盒牛奶退款",
        tags: ["sample", "refund"],
        status: "confirmed",
      },
    ],
    { userId: "local", cloudSyncEnabled: false }
  );

  setSandboxFlag(true);
}

/**
 * Exits sandbox mode:
 * - keepSamples = false: permanently clears all sandbox sample records (clean slate)
 * - keepSamples = true: moves the 8 sample records into the user's real ledger
 */
export async function exitSandboxMode(keepSamples: boolean): Promise<void> {
  const sandboxRows = await db.expenses
    .filter((e) => e.ledger_id === SANDBOX_LEDGER_ID)
    .toArray();

  if (keepSamples) {
    await db.expenses.bulkPut(
      sandboxRows.map((row) => ({
        ...row,
        ledger_id: REAL_LEDGER_ID,
        tags: row.tags.filter((t) => t !== "sample"),
      }))
    );
  } else if (sandboxRows.length > 0) {
    await db.expenses.bulkDelete(sandboxRows.map((r) => r.id));
  }

  setSandboxFlag(false);
}

/**
 * Utility to clean any legacy sample rows that were previously inserted with tag "sample".
 */
export async function clearAllSampleData(): Promise<number> {
  const sampleRows = await db.expenses
    .filter(
      (e) =>
        e.ledger_id === SANDBOX_LEDGER_ID ||
        (Array.isArray(e.tags) && e.tags.includes("sample"))
    )
    .toArray();
  if (sampleRows.length > 0) {
    await db.expenses.bulkDelete(sampleRows.map((r) => r.id));
  }
  setSandboxFlag(false);
  return sampleRows.length;
}
