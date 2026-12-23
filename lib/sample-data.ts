"use client";

import { ensureSeedData, localCreateBatchExpenses } from "@/lib/db/dexie";

function daysAgoISO(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return d.toISOString().slice(0, 10);
}

/**
 * Populates 8 realistic sample transactions so new visitors can immediately
 * explore charts, price tracking, subscriptions, warranty vault, and search.
 */
export async function seedSampleExpenses(): Promise<void> {
  await ensureSeedData();
  await localCreateBatchExpenses(
    [
      {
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
        notes: "示例账单",
        tags: ["sample"],
        status: "confirmed",
      },
      {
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
}
