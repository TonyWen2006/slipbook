import { describe, expect, it } from "vitest";
import { parseBillCsv } from "@/lib/bill-importer";
import { computeBudgetForecast } from "@/lib/budget-forecast";
import { buildIcsCalendar } from "@/lib/ics-export";
import { hammingDistanceHex } from "@/lib/perceptual-hash";
import {
  computeReconciliation,
  computeTwoWayReconciliation,
  merchantSimilarity,
  scoreReconciliationMatch,
} from "@/lib/reconciliation";
import {
  fromRemoteExpense,
  resolveSyncMerge,
  toRemoteExpense,
} from "@/lib/db/sync-mapper";
import { buildBackupManifest, sanitizeBackupPayload } from "@/lib/full-backup";
import { buildExpensesCsv } from "@/lib/export-utils";
import { convertAmount } from "@/lib/exchange-rates";
import {
  createDefaultOnboardingState,
  shouldShowBackupReminder,
  shouldShowCloseCoach,
  shouldShowFirstScanCoach,
  shouldShowImportChecklist,
  shouldShowInstallPrompt,
  shouldShowProgressCard,
  shouldShowWelcome,
} from "@/lib/onboarding";
import { verifyReceiptMath } from "@/lib/receipt-math";
import { computeMonthlyCloseSummary } from "@/lib/monthly-close";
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

describe("Cloud Sync Mapper (v2 schema round-trip)", () => {
  it("preserves refund type, account_id, parent_id, subcategory_id, and fx fields", () => {
    const original: Expense = {
      id: "exp-refund-1",
      ledger_id: "local-default",
      user_id: "user-1",
      type: "refund",
      account_id: "acc-credit",
      to_account_id: null,
      parent_id: "exp-orig-1",
      merchant_name: "Apple Store (Refund)",
      transaction_date: "2026-12-22",
      total_amount: 199,
      currency: "CNY",
      fx_rate: 1.07,
      base_amount: 212.93,
      category: "shopping",
      category_id: "cat-shopping",
      subcategory_id: "sub-electronics",
      items: [{ name: "Cable", quantity: 1, unit_price: 199, total_price: 199 }],
      notes: "Returned item",
      tags: ["refund"],
      receipt_image_path: null,
      local_image_id: "local-img-99",
      image_hash: "sha256-abc",
      perceptual_hash: "0011223344556677",
      match_status: "matched",
      import_batch_id: "batch-1",
      is_warranty: true,
      warranty_months: 12,
      is_recurring: false,
      status: "draft",
      sync_status: "local_only",
      version: 3,
      created_at: "2026-12-22T08:00:00Z",
      updated_at: "2026-12-22T09:00:00Z",
    };

    const remote = toRemoteExpense(original, "user-1", "user-1/2026-12/exp-refund-1.webp");
    const roundTripped = fromRemoteExpense(remote, original);

    expect(roundTripped.type).toBe("refund");
    expect(roundTripped.account_id).toBe("acc-credit");
    expect(roundTripped.parent_id).toBe("exp-orig-1");
    expect(roundTripped.subcategory_id).toBe("sub-electronics");
    expect(roundTripped.fx_rate).toBe(1.07);
    expect(roundTripped.base_amount).toBe(212.93);
    expect(roundTripped.local_image_id).toBe("local-img-99");
    expect(roundTripped.status).toBe("draft");
    expect(roundTripped.version).toBe(3);
  });
});

describe("Two-Way Reconciliation (amount mismatch + ledger-only)", () => {
  it("detects amount_mismatch and reports ledgerOnlyExpenses within statement window", () => {
    const txns: StatementTxn[] = [
      {
        id: "t-tip",
        ledger_id: "local-default",
        account_id: "acc-credit",
        txn_time: "2026-12-20",
        merchant: "Starbucks HK",
        amount: 46,
        currency: "HKD",
        direction: "out",
        source: "alipay",
        external_id: "ext-tip",
        match_status: "unmatched",
        import_batch_id: "b2",
        created_at: "2026-12-20T00:00:00Z",
      },
    ];

    const expenses: Expense[] = [
      {
        id: "e-tip",
        user_id: "local",
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Starbucks HK",
        transaction_date: "2026-12-20",
        total_amount: 45,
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
      },
      {
        id: "e-cash",
        user_id: "local",
        type: "expense",
        account_id: "acc-cash",
        merchant_name: "Street Bakery",
        transaction_date: "2026-12-20",
        total_amount: 18,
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
      },
    ];

    const report = computeTwoWayReconciliation(txns, expenses);
    expect(report.statementResults).toHaveLength(1);
    expect(report.statementResults[0].bucket).toBe("amount_mismatch");
    expect(report.statementResults[0].amountDiff).toBe(1);
    expect(report.ledgerOnlyExpenses).toHaveLength(1);
    expect(report.ledgerOnlyExpenses[0].id).toBe("e-cash");
  });

  it("matches 10% service charge mismatch with explainable reason & detects 2-receipt combo match", () => {
    const txns: StatementTxn[] = [
      {
        id: "t-svc",
        ledger_id: "local-default",
        account_id: "acc-credit",
        txn_time: "2026-12-21",
        merchant: "Ichiran Ramen",
        amount: 110,
        currency: "HKD",
        direction: "out",
        source: "bank_csv",
        external_id: "ext-svc",
        match_status: "unmatched",
        import_batch_id: "b3",
        created_at: "2026-12-21T00:00:00Z",
      },
      {
        id: "t-combo",
        ledger_id: "local-default",
        account_id: "acc-credit",
        txn_time: "2026-12-22",
        merchant: "Mall Consolidated Charge",
        amount: 80,
        currency: "HKD",
        direction: "out",
        source: "bank_csv",
        external_id: "ext-combo",
        match_status: "unmatched",
        import_batch_id: "b3",
        created_at: "2026-12-22T00:00:00Z",
      },
    ];

    const expenses: Expense[] = [
      {
        id: "e-ramen",
        user_id: "local",
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Ichiran Ramen",
        transaction_date: "2026-12-21",
        total_amount: 100,
        currency: "HKD",
        category: "food",
        items: [],
        notes: "",
        tags: [],
        receipt_image_path: null,
        status: "confirmed",
        sync_status: "local_only",
        created_at: "2026-12-21T00:00:00Z",
        updated_at: "2026-12-21T00:00:00Z",
      },
      {
        id: "e-c1",
        user_id: "local",
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Coffee Shop A",
        transaction_date: "2026-12-22",
        total_amount: 32,
        currency: "HKD",
        category: "food",
        items: [],
        notes: "",
        tags: [],
        receipt_image_path: null,
        status: "confirmed",
        sync_status: "local_only",
        created_at: "2026-12-22T00:00:00Z",
        updated_at: "2026-12-22T00:00:00Z",
      },
      {
        id: "e-c2",
        user_id: "local",
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Bakery B",
        transaction_date: "2026-12-22",
        total_amount: 48,
        currency: "HKD",
        category: "food",
        items: [],
        notes: "",
        tags: [],
        receipt_image_path: null,
        status: "confirmed",
        sync_status: "local_only",
        created_at: "2026-12-22T00:00:00Z",
        updated_at: "2026-12-22T00:00:00Z",
      },
    ];

    const report = computeTwoWayReconciliation(txns, expenses);
    const svc = report.statementResults.find((r) => r.txn.id === "t-svc")!;
    expect(svc.bucket).toBe("amount_mismatch");
    expect(svc.reasonEn).toContain("+10%");

    const combo = report.statementResults.find((r) => r.txn.id === "t-combo")!;
    expect(combo.bucket).toBe("pending_review");
    expect(combo.comboExpenses).toHaveLength(2);
  });
});

describe("Sync Soft-Delete (Tombstone) & Conflict Resolution", () => {
  const baseExp: Expense = {
    id: "sync-1",
    user_id: "u1",
    type: "expense",
    account_id: "acc-octopus",
    merchant_name: "Cafe",
    transaction_date: "2026-12-20",
    total_amount: 40,
    currency: "HKD",
    category: "food",
    items: [],
    notes: "",
    tags: [],
    receipt_image_path: null,
    status: "confirmed",
    sync_status: "synced",
    version: 2,
    created_at: "2026-12-20T08:00:00.000Z",
    updated_at: "2026-12-20T08:00:00.123Z",
  };

  it("propagates remote tombstone deletion to clean local records", () => {
    const decision = resolveSyncMerge(baseExp, { ...baseExp, version: 3 }, true);
    expect(decision.action).toBe("delete_local");
  });

  it("flags conflict when remote deletes a record with unsynced local edits", () => {
    const dirtyLocal: Expense = { ...baseExp, sync_status: "pending", total_amount: 45 };
    const decision = resolveSyncMerge(dirtyLocal, { ...baseExp, version: 3 }, true);
    expect(decision.action).toBe("conflict");
  });

  it("compares UTC epochs numerically (.123Z vs .123456+00:00) and flags concurrent edits", () => {
    const dirtyLocal: Expense = {
      ...baseExp,
      sync_status: "pending",
      total_amount: 42,
      version: 2,
      updated_at: "2026-12-20T08:00:00.500Z",
    };
    const remote: Expense = {
      ...baseExp,
      total_amount: 48,
      version: 2,
      updated_at: "2026-12-20T08:00:00.900000+00:00",
    };
    const decision = resolveSyncMerge(dirtyLocal, remote, false);
    expect(decision.action).toBe("conflict");
  });
});

describe("Receipt Math Self-Check, Full Backup Manifest & Monthly Close", () => {
  it("flags receipt arithmetic discrepancy > 0.01", () => {
    const mismatch = verifyReceiptMath({
      total_amount: 108,
      subtotal: 100,
      discount: 0,
      service_charge: 0,
      tax: 0,
      tip: 0,
      items: [],
      currency: "HKD",
    });
    expect(mismatch.checked).toBe(true);
    expect(mismatch.valid).toBe(false);
    expect(mismatch.diff).toBe(8);

    const exact = verifyReceiptMath({
      total_amount: 110,
      subtotal: 100,
      service_charge: 10,
      items: [],
      currency: "HKD",
    });
    expect(exact.valid).toBe(true);
  });

  it("builds deterministic SHA-256 manifest for full archive backup", async () => {
    const { manifest } = await buildBackupManifest(
      {
        expenses: [],
        accounts: [],
        categories: [],
        rules: [],
        budgets: [],
        statement_txns: [],
        monthly_closures: [],
        settings: { primaryCurrency: "HKD", lang: "zh" },
      },
      [
        {
          id: "img-1",
          sha256: "abc123",
          mime_type: "image/webp",
          file: "images/img-1.webp",
          created_at: "2026-12-23T00:00:00Z",
        },
      ]
    );
    expect(manifest.app).toBe("Slipbook");
    expect(manifest.counts.images).toBe(1);
    expect(manifest.data_sha256.length).toBeGreaterThanOrEqual(8);
  });

  it("computes Monthly Close evidence coverage accurately", () => {
    const summary = computeMonthlyCloseSummary({
      month: "2026-12",
      primaryCurrency: "HKD",
      expenses: [
        {
          id: "e1",
          user_id: "local",
          type: "expense",
          account_id: "acc-octopus",
          merchant_name: "7-Eleven",
          transaction_date: "2026-12-10",
          total_amount: 25,
          currency: "HKD",
          category: "food",
          items: [],
          notes: "",
          tags: [],
          receipt_image_path: null,
          local_image_id: "img-1",
          status: "confirmed",
          sync_status: "local_only",
          created_at: "",
          updated_at: "",
        },
        {
          id: "e2",
          user_id: "local",
          type: "expense",
          account_id: "acc-cash",
          merchant_name: "Taxi",
          transaction_date: "2026-12-12",
          total_amount: 75,
          currency: "HKD",
          category: "transport",
          items: [],
          notes: "",
          tags: [],
          receipt_image_path: null,
          local_image_id: null,
          status: "confirmed",
          sync_status: "local_only",
          created_at: "",
          updated_at: "",
        },
      ],
      statementTxns: [],
    });

    expect(summary.totalCount).toBe(2);
    expect(summary.matchedCount).toBe(1);
    expect(summary.missingReceiptCount).toBe(1);
    expect(summary.missingReceiptAmount).toBe(75);
    expect(summary.evidenceCoveragePct).toBe(50);
  });
});

describe("Code Audit Fixes: CSV Direction, Formula Injection, Hungarian Recon & Onboarding Predicates", () => {
  it("parses unsigned bank CSV positive amounts as 'in', negative as 'out', and handles Deposit/Withdrawal + quoted newlines", () => {
    const bankCsv = [
      "Date,Description,Amount,Remark",
      '2026-12-01,Salary Payroll,25000.00,"Monthly pay\nline 2"',
      "2026-12-02,MTR Transit,-24.50,Commute",
    ].join("\n");

    const parsed = parseBillCsv(bankCsv, "HKD");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].direction).toBe("in");
    expect(parsed.rows[0].amount).toBe(25000);
    expect(parsed.rows[1].direction).toBe("out");
    expect(parsed.rows[1].amount).toBe(24.5);

    const splitColCsv = [
      "Date,Details,Deposit,Withdrawal",
      "2026-12-05,FPS Transfer In,800.00,",
      "2026-12-06,Cafe Latte,,45.00",
    ].join("\n");
    const parsed2 = parseBillCsv(splitColCsv, "HKD");
    expect(parsed2.rows).toHaveLength(2);
    expect(parsed2.rows[0].direction).toBe("in");
    expect(parsed2.rows[1].direction).toBe("out");
  });

  it("neutralizes Excel CSV formula injection prefixes", () => {
    const csv = buildExpensesCsv([
      {
        id: "f1",
        user_id: "local",
        merchant_name: "=CMD|' /C calc'!A0",
        transaction_date: "2026-12-20",
        total_amount: 10,
        currency: "HKD",
        category: "other",
        items: [],
        notes: "+1+1",
        tags: [],
        receipt_image_path: null,
        status: "confirmed",
        sync_status: "local_only",
        created_at: "",
        updated_at: "",
      },
    ]);
    expect(csv).toContain("'=CMD");
    expect(csv).toContain("'+1+1");
  });

  it("uses global optimal assignment so an earlier mismatch does not steal an exact match from a later txn", () => {
    const txns: StatementTxn[] = [
      {
        id: "t-mismatch-first",
        ledger_id: "local-default",
        account_id: "acc-credit",
        txn_time: "2026-12-20",
        merchant: "Starbucks",
        amount: 55, // +10% higher than e-exact (50), would greedily steal e-exact if greedy
        currency: "HKD",
        direction: "out",
        source: "bank_csv",
        external_id: "ext-m1",
        match_status: "unmatched",
        import_batch_id: "b4",
        created_at: "",
      },
      {
        id: "t-exact-second",
        ledger_id: "local-default",
        account_id: "acc-credit",
        txn_time: "2026-12-20",
        merchant: "Starbucks",
        amount: 50, // exact match with e-exact!
        currency: "HKD",
        direction: "out",
        source: "bank_csv",
        external_id: "ext-m2",
        match_status: "unmatched",
        import_batch_id: "b4",
        created_at: "",
      },
    ];

    const expenses: Expense[] = [
      {
        id: "e-exact",
        user_id: "local",
        type: "expense",
        account_id: "acc-credit",
        merchant_name: "Starbucks",
        transaction_date: "2026-12-20",
        total_amount: 50,
        currency: "HKD",
        category: "food",
        items: [],
        notes: "",
        tags: [],
        receipt_image_path: null,
        status: "confirmed",
        sync_status: "local_only",
        created_at: "",
        updated_at: "",
      },
    ];

    const report = computeTwoWayReconciliation(txns, expenses);
    const exactRes = report.statementResults.find((r) => r.txn.id === "t-exact-second")!;
    expect(exactRes.bucket).toBe("auto_matched");
    expect(exactRes.bestExpense?.id).toBe("e-exact");
  });

  it("validates backup payload with Zod and rejects unknown FX currencies", () => {
    const { data, invalidRowsSkipped } = sanitizeBackupPayload({
      expenses: [
        {
          id: "ok-1",
          merchant_name: "Cafe",
          transaction_date: "2026-12-20",
          total_amount: 30,
          currency: "HKD",
          category: "food",
        },
        { bad: "corrupted-row" },
      ],
    });
    expect(data.expenses).toHaveLength(1);
    expect(invalidRowsSkipped).toBe(1);
    expect(() => convertAmount(100, "XYZ_UNKNOWN", "HKD")).toThrow();
  });

  it("evaluates all 7 onboarding trigger predicates deterministically", () => {
    const fresh = createDefaultOnboardingState();
    expect(shouldShowWelcome(fresh, { realExpenseCount: 0 })).toBe(true);
    expect(shouldShowWelcome({ ...fresh, sandbox: true }, { realExpenseCount: 0 })).toBe(false);
    expect(shouldShowFirstScanCoach(fresh)).toBe(true);
    expect(shouldShowProgressCard(fresh, { realExpenseCount: 2 })).toBe(true);
    expect(shouldShowProgressCard(fresh, { realExpenseCount: 3 })).toBe(false);
    expect(shouldShowImportChecklist(fresh, { statementTxnCount: 0 })).toBe(true);
    expect(shouldShowCloseCoach(fresh, { hasReconcileBuckets: true })).toBe(true);
    expect(shouldShowBackupReminder(fresh, { realExpenseCount: 20, dayOfMonth: 15 })).toBe(true);
    expect(
      shouldShowInstallPrompt({ ...fresh, visits: 2 }, { isStandalone: false, isIOS: true })
    ).toBe(true);
    expect(
      shouldShowInstallPrompt({ ...fresh, visits: 1 }, { isStandalone: false, isIOS: true })
    ).toBe(false);
  });
});
