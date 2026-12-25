import { describe, expect, it } from "vitest";
import { computeBudgetForecast } from "@/lib/budget-forecast";
import { spendingTrend } from "@/lib/spending-trends";
import { addMonthsISO, detectSubscriptions, upcomingSubscriptions } from "@/lib/subscriptions";
import type { Expense } from "@/lib/types/expense";

const expense = (patch: Partial<Expense> = {}): Expense => ({
  id:"e",user_id:"local",ledger_id:"local-default",account_id:"cash",type:"expense",merchant_name:"Music",
  transaction_date:"2026-12-05",total_amount:100,currency:"HKD",category:"entertainment",items:[],notes:"",tags:[],
  receipt_image_path:null,status:"confirmed",sync_status:"local_only",created_at:"",updated_at:"",...patch,
});
const rates = {HKD:8,USD:1};

describe("Personal budget and trends", () => {
  it("reserves upcoming charges, prevents overspending remaining allowance", () => {
    const f = computeBudgetForecast({monthlyLimit:1000,spentThisMonth:600,upcomingCharges:150,now:new Date(2026,11,24)});
    expect(f.flexibleRemaining).toBe(250);
    expect(f.safeDailySpendToday).toBe(31.25);
    expect(f.projectedMonthEnd).toBeGreaterThanOrEqual(750);
    expect(computeBudgetForecast({monthlyLimit:1000,spentThisMonth:900,upcomingCharges:150,now:new Date(2026,11,24)}).safeDailySpendToday).toBe(0);
  });
  it("never projects below actual spending on the last day", () => {
    expect(computeBudgetForecast({monthlyLimit:1000,spentThisMonth:700,now:new Date(2026,11,31)}).projectedMonthEnd).toBe(700);
  });
  it("does not invent a rollover without prior recorded spending", () => {
    expect(computeBudgetForecast({monthlyLimit:1000,spentThisMonth:0,rolloverEnabled:true,now:new Date(2026,11,1)}).rolloverCarry).toBe(0);
  });
  it("compares equivalent days, excludes future and non-spending, preserves refund and FX", () => {
    const entries = [
      expense({transaction_date:"2026-11-10",total_amount:100}),
      expense({transaction_date:"2026-11-29",total_amount:999}),
      expense({total_amount:150}),
      expense({type:"refund",total_amount:20}),
      expense({type:"income",total_amount:500}),
      expense({type:"transfer",total_amount:500}),
      expense({status:"draft",total_amount:500}),
      expense({transaction_date:"2026-12-31",total_amount:500}),
      expense({currency:"USD",total_amount:5,base_amount:40,base_currency:"HKD"}),
    ];
    const t=spendingTrend(entries,"HKD",rates,new Date(2026,11,24));
    expect(t.months).toHaveLength(6);
    expect(t.months.at(-1)?.net).toBe(170);
    expect(t.comparablePrevious).toBe(100);
    expect(t.change).toBe(70);
  });
});

describe("Subscription evidence", () => {
  it("separates currency, account, refunds and drafts", () => {
    const entries=[expense({transaction_date:"2026-11-05"}),expense({currency:"USD"}),expense({type:"refund"}),
      expense({account_id:"bank"}),expense({status:"draft"}),expense({type:"income"})];
    expect(detectSubscriptions(entries)).toEqual([]);
  });
  it("clamps real calendar month ends including leap years", () => {
    expect(addMonthsISO("2028-01-31",1)).toBe("2028-02-29");
    expect(addMonthsISO("2028-02-29",12)).toBe("2029-02-28");
    const subs=detectSubscriptions([expense({transaction_date:"2026-01-31",is_recurring:true})]);
    expect(subs[0].next_expected_date).toBe("2026-02-28");
    expect(upcomingSubscriptions(subs,"2026-03-01")).toEqual([]);
  });
  it("does not infer periodicity from a mean gap alone", () => {
    expect(detectSubscriptions([expense({transaction_date:"2026-10-01"}),expense({transaction_date:"2026-10-11"}),expense({transaction_date:"2026-11-30"})])).toEqual([]);
  });
  it("does not treat future entries as evidence or replace a manual subscription with unrelated purchase", () => {
    const subscriptions=detectSubscriptions([expense({transaction_date:"2026-11-05",is_recurring:true}),expense({transaction_date:"2026-11-07",total_amount:200}),expense({transaction_date:"2027-01-05"})],"2026-12-01");
    expect(subscriptions[0]).toMatchObject({average_amount:100,last_date:"2026-11-05",next_expected_date:"2026-12-05"});
  });
});
