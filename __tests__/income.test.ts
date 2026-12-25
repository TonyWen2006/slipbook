import { describe, expect, it } from "vitest";
import { extractedType, incomeCategoryId, incomeCategoryLabel, normalizeCategoryId, suggestIncomeKey, suggestStatementType, validateConfirmedTransfer } from "@/lib/income";
import { summarizeCashFlow } from "@/lib/ledger-money";
import { ReceiptExtractionSchema, type Expense, type StatementTxn } from "@/lib/types/expense";
import { toRemoteExpense, fromRemoteExpense } from "@/lib/db/sync-mapper";
import { computeMonthlyCloseSummary } from "@/lib/monthly-close";
import { buildExpensesCsv } from "@/lib/export-utils";
import { parseBillCsv } from "@/lib/bill-importer";

const expense=(patch:Partial<Expense>={}):Expense=>({id:"e",user_id:"local",ledger_id:"local-default",type:"income",
  account_id:"bank",merchant_name:"Salary",transaction_date:"2026-12-24",total_amount:1000,currency:"HKD",category:"other",category_id:"income-salary",items:[],notes:"",tags:[],receipt_image_path:null,status:"confirmed",sync_status:"local_only",created_at:"",updated_at:"",...patch});

describe("Unified income ledger",()=>{
  it("separates income, spending, refunds and own transfers",()=>{
    expect(summarizeCashFlow([expense(),expense({type:"expense",total_amount:300}),expense({type:"refund",total_amount:50}),
      expense({type:"transfer",total_amount:200}),expense({status:"draft",total_amount:999}),expense({is_deleted:true,total_amount:999})],"HKD"))
      .toEqual({income:1000,spending:250,balance:750});
  });
  it("keeps old income category compatible and rejects expense categories for income",()=>{
    expect(normalizeCategoryId("income","food","cat-food")).toBe("income-other");
    expect(normalizeCategoryId("expense","food","income-salary")).toBe("cat-food");
    expect(incomeCategoryId("salary")).toBe("income-salary");
    expect(incomeCategoryLabel("income-salary",[],"en")).toBe("Salary");
  });
  it("preserves a custom income category on cloud round trip and exports the transaction type",()=>{
    const id="income-custom:abc:"+encodeURIComponent("Side project");
    const e=expense({category_id:id});
    expect(fromRemoteExpense(toRemoteExpense(e,"user",null),e)).toMatchObject({type:"income",category_id:id});
    expect(incomeCategoryLabel(id,[],"en")).toBe("Side project");
    expect(buildExpensesCsv([e])).toContain("income-custom:abc:");
    expect(buildExpensesCsv([e])).toContain("Transaction type");
  });
  it("requires both different accounts before confirming a transfer",()=>{
    expect(()=>validateConfirmedTransfer(expense({type:"transfer"}))).toThrow();
    expect(()=>validateConfirmedTransfer(expense({type:"transfer",to_account_id:"bank"}))).toThrow();
    expect(()=>validateConfirmedTransfer(expense({type:"transfer",to_account_id:"cash"}))).not.toThrow();
    expect(()=>validateConfirmedTransfer(expense({type:"transfer",status:"draft"}))).not.toThrow();
  });
  it("keeps legacy receipt refund compatibility and parses explicit new receipt types",()=>{
    expect(extractedType(ReceiptExtractionSchema.parse({is_refund:true}))).toBe("refund");
    expect(extractedType(ReceiptExtractionSchema.parse({type:"income",income_category:"scholarship"}))).toBe("income");
    expect(extractedType(ReceiptExtractionSchema.parse({type:"transfer"}))).toBe("transfer");
    expect(suggestIncomeKey("兼职工资")).toBe("freelance");
  });
  it("does not classify every payment from another person as an internal transfer",()=>{
    expect(suggestStatementType("in","Generic transfer from Alice")).toBe("income");
    expect(suggestStatementType("in","Refund")).toBe("refund");
    expect(suggestStatementType("out","Octopus top-up")).toBe("transfer");
    expect(suggestStatementType("in","本人账户转账")).toBe("transfer");
    const parsed=parseBillCsv("Date,Description,Amount,Direction\n2026-12-24,Refund,50,in\n2026-12-24,Octopus top-up,100,out","HKD");
    expect(parsed.rows.map(r=>r.suggested_type)).toEqual(["refund","transfer"]);
  });
  it("does not count transfer rows or income in monthly expense evidence coverage",()=>{
    const t:StatementTxn={id:"t",ledger_id:"local-default",account_id:"bank",txn_time:"2026-12-24",merchant:"Transfer",amount:20,currency:"HKD",direction:"out",suggested_type:"transfer",source:"bank_csv",external_id:"x",match_status:"unmatched",import_batch_id:"b",created_at:""};
    const summary=computeMonthlyCloseSummary({month:"2026-12",primaryCurrency:"HKD",expenses:[expense()],statementTxns:[t]});
    expect(summary.totalCount).toBe(0);
    expect(summary.missingReceiptCount).toBe(0);
  });
});
