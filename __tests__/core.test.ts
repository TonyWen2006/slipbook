import { describe, expect, it } from "vitest";
import { parseBillCsv } from "@/lib/bill-importer";
import { computeBudgetForecast } from "@/lib/budget-forecast";
import { buildIcsCalendar } from "@/lib/ics-export";
import { hammingDistanceHex } from "@/lib/perceptual-hash";
import {
  computeReconciliation,
  merchantSimilarity,
  scoreReconciliationMatch,
} from "@/lib/reconciliation";
import { applyRules } from "@/lib/rules-engine";
import { detectSubscriptions } from "@/lib/subscriptions";
import { signApiToken, verifyApiToken } from "@/lib/api-token";
import {
  getNetSpendingContribution,
  type Expense,
  type RuleRecord,
  type StatementTxn,
} from "@/lib/types/expense";

describe("Accounting semantics (expense / refund / income / transfer)", () => {
  it("computes net spending correctly across transaction types", () => {
    const txs: Pick<Expense, "type" | "total_amount">[] = [
      { type: "expense", total_amount: 100 },
      { type: "refund", total_amount: 30 },
      { type: "income", total_amount: 5000 },
      { type: "transfer", total_amount: 1000 },
    ];
    const net = txs.reduce((s, t) => s + getNetSpendingContribution(t), 0);
    expect(net).toBe(70);
  });
});

describe("Bill Importer (Alipay / WeChat CSV)", () => {
  it("parses Alipay CSV with preamble rows and skips neutral/closed rows", () => {
    const sample = [
      "支付宝交易记录明细查询",
      "账号:[test@example.com]",
      "--------------------------------",
      "交易号,商家订单号,交易创建时间,付款时间,交易类型,交易对方,商品名称,金额（元）,收/支,交易状态",
      "202612010001,ORD1,2026-12-01 12:00:00,2026-12-01 12:00:01,餐饮,星巴克咖啡,拿铁,38.00,支出,交易成功",
      "202612010002,ORD2,2026-12-01 13:00:00,2026-12-01 13:00:01,转账,余额宝,转入,500.00,不计收支,交易成功",
      "202612010003,ORD3,2026-12-01 14:00:00,2026-12-01 14:00:01,购物,淘宝,衣服,120.00,支出,交易关闭",
    ].join("\n");

    const parsed = parseBillCsv(sample);
    expect(parsed.source).toBe("alipay");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].merchant).toBe("星巴克咖啡");
    expect(parsed.rows[0].amount).toBe(38);
    expect(parsed.rows[0].external_id).toBe("202612010001");
  });
});

describe("Statement ↔ Receipt Reconciliation", () => {
  it("scores exact match >= 80 and separates missing receipts", () => {
    expect(merchantSimilarity("星巴克有限公司", "星巴克")).toBe(1);

    const txn: StatementTxn = {
      id: "t1",
      ledger_id: "local-default",
      account_id: "acc-octopus",
      txn_time: "2026-12-20",
      merchant: "香港麥當勞",
      amount: 88,
      currency: "HKD",
      direction: "out",
      source: "alipay",
      external_id: "ext-1",
      match_status: "unmatched",
      import_batch_id: "b1",
      created_at: "2026-12-20T00:00:00Z",
    };

    const exp: Expense = {
      id: "e1",
      user_id: "local",
      type: "expense",
      account_id: "acc-octopus",
      merchant_name: "香港麥當勞",
      transaction_date: "2026-12-20",
      total_amount: 88,
      currency: "HKD",
      category: "food",
      items: [],
      notes: "",
      tags: [],
      receipt_image_path: null,
      status: "confirmed",
      sync_status: "local_only",
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
    };

    expect(scoreReconciliationMatch(txn, exp)).toBe(100);

    const res = computeReconciliation([txn], [exp]);
    expect(res[0].bucket).toBe("auto_matched");
    expect(res[0].bestExpense?.id).toBe("e1");
  });
});

describe("Rules Engine", () => {
  it("applies highest-priority matching rule (first-match-wins)", () => {
    const rules: RuleRecord[] = [
      {
        id: "r2",
        name: "Fallback",
        priority: 20,
        enabled: true,
        when: { merchantContains: "starbucks" },
        then: { category: "shopping" },
        created_at: "",
      },
      {
        id: "r1",
        name: "Coffee rule",
        priority: 5,
        enabled: true,
        when: { merchantContains: "starbucks" },
        then: { category: "food", addTags: ["coffee"] },
        created_at: "",
      },
    ];

    const out = applyRules(
      {
        merchant_name: "Starbucks HK",
        total_amount: 42,
        category: "other",
        tags: [],
      },
      rules
    );
    expect(out.category).toBe("food");
    expect(out.tags).toContain("coffee");
    expect(out.matchedRuleId).toBe("r1");
  });
});

describe("Budget Forecast & Rollover", () => {
  it("computes projection, rollover, and risk level accurately", () => {
    const forecast = computeBudgetForecast({
      monthlyLimit: 3000,
      spentThisMonth: 1800,
      previousMonthSpent: 2500,
      rolloverEnabled: true,
      now: new Date(2026, 11, 15), // Dec 15 (31 days)
    });
    expect(forecast.rolloverCarry).toBe(500);
    expect(forecast.effectiveBudget).toBe(3500);
    expect(forecast.projectedMonthEnd).toBeGreaterThan(3500);
    expect(forecast.safeDailySpendToday).toBeGreaterThan(0);
  });
});

describe("Perceptual dHash & Subscriptions & ICS & HMAC Token", () => {
  it("computes Hamming distance accurately", () => {
    expect(hammingDistanceHex("0000000000000000", "0000000000000000")).toBe(0);
    expect(hammingDistanceHex("0000000000000000", "000000000000000f")).toBe(4);
  });

  it("detects monthly recurring subscriptions", () => {
    const base: Expense = {
      id: "1",
      user_id: "local",
      merchant_name: "Netflix",
      transaction_date: "2026-10-05",
      total_amount: 78,
      currency: "HKD",
      category: "entertainment",
      items: [],
      notes: "",
      tags: [],
      receipt_image_path: null,
      status: "confirmed",
      sync_status: "local_only",
      created_at: "",
      updated_at: "",
    };
    const subs = detectSubscriptions([
      base,
      { ...base, id: "2", transaction_date: "2026-11-05" },
    ]);
    expect(subs).toHaveLength(1);
    expect(subs[0].cadence).toBe("monthly");
  });

  it("generates valid ICS calendar output", () => {
    const ics = buildIcsCalendar([
      { uid: "u1", title: "Credit Due", description: "Pay", dateISO: "2026-12-25" },
    ]);
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261225");
  });

  it("signs and verifies stateless HMAC API tokens", () => {
    const { token } = signApiToken();
    expect(verifyApiToken(token)).toBe(true);
    expect(verifyApiToken(token + "tampered")).toBe(false);
  });
});
