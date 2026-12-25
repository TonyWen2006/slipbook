import { describe, expect, it } from "vitest";
import { buildUpcomingReminders, isValidReminderDate, warrantyExpiry } from "@/lib/reminders";
import { buildExpensesCsv } from "@/lib/export-utils";
import { INCOME_OTHER_ID, safeIncomeCategoryId } from "@/lib/income";
import type { Account, Expense } from "@/lib/types/expense";

const acc: Account = { id:"acc-credit",name:"Credit",ledger_id:"local-default",type:"credit",currency:"HKD",opening_balance:0,archived:false,created_at:"",statement_day:5,due_day:25 };
const expense = (patch:Partial<Expense>={}):Expense => ({id:"a",user_id:"local",ledger_id:"local-default",account_id:"acc-credit",type:"expense",merchant_name:"Subscription",transaction_date:"2026-11-25",total_amount:100,currency:"HKD",category:"utilities",items:[],notes:"",tags:[],receipt_image_path:null,status:"confirmed",sync_status:"local_only",created_at:"",updated_at:"",...patch});
const reminders=(accounts:Account[]=[],expenses:Expense[]=[],ledgerId="local-default")=>buildUpcomingReminders({accounts,expenses,ledgerId,today:"2026-12-24",lang:"en"});

describe("verified reminder sources",()=>{
  it("never creates the legacy default Dec 25 credit card reminder",()=>{
    expect(reminders([acc])).toEqual([]);
    expect(reminders([{...acc,payment_due_date:"2026-12-25"}])).toMatchObject([{dateISO:"2026-12-25",title:"Credit Payment due"}]);
  });
  it("does not roll paid/expired dates into next month, include archived or sandbox accounts, or invent dates",()=>{
    expect(reminders([{...acc,payment_due_date:"2026-12-23"},{...acc,id:"a",payment_due_date:"2027-03-01"},{...acc,id:"b",archived:true,payment_due_date:"2026-12-25"},{...acc,id:"c",ledger_id:"sandbox",payment_due_date:"2026-12-25"}])).toEqual([]);
    expect(reminders([{...acc,ledger_id:"sandbox",payment_due_date:"2026-12-25"}],[],"sandbox")).toEqual([]);
    expect(isValidReminderDate("2026-02-30")).toBe(false);
  });
  it("does not treat inferred recurring patterns as confirmed reminders; labels user-marked forecasts",()=>{
    const history=[expense({id:"old",transaction_date:"2026-10-25"}),expense()];
    expect(reminders([],history)).toEqual([]);
    expect(reminders([],[history[0],{...history[1],is_recurring:true}])).toMatchObject([{dateISO:"2026-12-25",title:"Subscription Expected renewal (HK$100.00)"}]);
    expect(reminders([],[expense({is_recurring:true,status:"draft"}),expense({is_recurring:true,ledger_id:"sandbox"}),expense({is_recurring:true,tags:["sample"]})])).toEqual([]);
  });
  it("requires a confirmed expense and recorded warranty duration; clamps month end",()=>{
    expect(reminders([],[expense({is_warranty:true}),expense({id:"b",is_warranty:true,warranty_months:1,type:"income"})])).toEqual([]);
    expect(reminders([],[expense({transaction_date:"2026-10-31",is_warranty:true,warranty_months:3})])).toMatchObject([{dateISO:"2027-01-31",title:"Subscription Estimated warranty end"}]);
  });
  it("never manufactures a 12-month warranty in the vault or CSV",()=>{
    const unknown=expense({is_warranty:true,warranty_months:0});
    expect(warrantyExpiry(unknown)).toBeUndefined();
    expect(buildExpensesCsv([unknown])).toContain(",Unknown,");
    expect(buildExpensesCsv([unknown])).not.toContain("12m");
    const known=expense({transaction_date:"2026-01-31",is_warranty:true,warranty_months:1});
    expect(warrantyExpiry(known)).toBe("2026-02-28");
    expect(buildExpensesCsv([known])).toContain(",1m,");
  });
});

describe("income category switching",()=>{
  it("keeps a nonempty valid category when the native selector emits an empty or expense value",()=>{
    for(const invalid of ["", undefined, null, "other", "cat-food"])expect(safeIncomeCategoryId(invalid)).toBe(INCOME_OTHER_ID);
    expect(safeIncomeCategoryId("income-salary")).toBe("income-salary");
    expect(safeIncomeCategoryId("income-custom:test:Freelance")).toBe("income-custom:test:Freelance");
  });
});
