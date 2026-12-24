import { describe, expect, it } from "vitest";
import { applyStatementAccount, existingTransferMatches, resolveStatementAccount, resolveTransferAccounts, summarizeBillRows } from "@/lib/statement-flow";
import { analyzeAssistant, AssistantStatsSchema, explicitDetails, localPlan } from "@/lib/assistant-analytics";
import type { Expense, Account } from "@/lib/types/expense";

const e=(patch:Partial<Expense>={}):Expense=>({id:"e",user_id:"local",ledger_id:"local-default",type:"expense",account_id:"bank",merchant_name:"Secret merchant",transaction_date:"2026-12-19",total_amount:100,currency:"HKD",category:"food",items:[],notes:"Private note",tags:["private tag"],receipt_image_path:"private.png",status:"confirmed",sync_status:"local_only",created_at:"",updated_at:"",...patch});
const accounts:Account[]=[{id:"bank",name:"Bank",type:"bank",currency:"HKD",ledger_id:"local-default",opening_balance:0,archived:false,created_at:""},{id:"oct",name:"Octopus",type:"ewallet",currency:"HKD",ledger_id:"local-default",opening_balance:0,archived:false,created_at:""}];
const now=new Date(2026,11,24);
describe("Signed statement import",()=>{
  it("makes positive Octopus transfers incoming, never implicitly outgoing",()=>{
    expect(resolveStatementAccount([{statement_account:"octopus",merchant_name:"Octopus transfer"}],accounts)).toBe("oct");
    expect(resolveStatementAccount([{statement_account:"unknown",merchant_name:"Octopus transfer"}],accounts)).toBeUndefined();
    expect(resolveTransferAccounts("oct","in")).toEqual({account_id:undefined,to_account_id:"oct"});
    expect(resolveTransferAccounts("oct","out","bank")).toEqual({account_id:"oct",to_account_id:"bank"});
    expect(resolveTransferAccounts("oct","unknown")).toEqual({account_id:undefined,to_account_id:null});
  });
  it("only recommends confirmed direction-matched history and detects exact transfer duplicates",()=>{
    const history=[e({type:"transfer",merchant_name:"Octopus transfer",to_account_id:"oct",total_amount:1000})];
    const row={...history[0],statement_direction:"in" as const};
    const mapped=applyStatementAccount(row,"oct",history,accounts);
    expect(mapped).toMatchObject({account_id:"bank",to_account_id:"oct"});
    expect(existingTransferMatches(mapped,history)).toHaveLength(1);
    expect(applyStatementAccount({...row,statement_direction:"out"},"oct",history,accounts).to_account_id).toBeNull();
  });
  it("separates signed transfer amount from spending and personal cashflow",()=>{
    const rows=[...([9.5,88,99,766,7.5,72.5,42,88].map(total_amount=>e({total_amount}))),...([1000,500].map(total_amount=>({...e({type:"transfer",total_amount,to_account_id:"oct"}),statement_direction:"in" as const,statement_account_id:"oct"})))];
    expect(summarizeBillRows(rows,"oct")[0]).toMatchObject({expense:1172.5,transferIn:1500,transferOut:0,net:-1172.5,accountNet:327.5});
  });
});
describe("Local-ledger assistant",()=>{
  it("calculates cashflow on confirmed scoped records without sharing raw data",()=>{
    const plan=localPlan("本月收入支出",undefined,now)!;
    const {stats}=analyzeAssistant([e(),e({type:"income",total_amount:400}),e({type:"refund",total_amount:20}),e({type:"transfer",total_amount:900}),e({status:"draft"}),e({transaction_date:"2026-11-02"})],plan,"HKD",{},[],false,now);
    expect(stats.totals).toEqual({income:400,spending:80,balance:320,expense:100,refund:20,transfer:900,count:4});
    expect(JSON.stringify(stats)).not.toMatch(/Secret merchant|private|bank/);
    expect(AssistantStatsSchema.parse({...stats,notes:"hidden"})).not.toHaveProperty("notes");
  });
  it("uses the previous structured intent with a different period and details only when explicit",()=>{
    const p=localPlan("本月收入",undefined,now)!;
    expect(localPlan("那上个月呢",p,now)).toMatchObject({type:"income",dateFrom:"2026-11-01",dateTo:"2026-11-30"});
    expect(explicitDetails("本月收入",p)).toBe(false);
    expect(explicitDetails("最大一笔支出",localPlan("最大一笔支出",undefined,now)!)).toBe(true);
  });
  it("flags large and potentially duplicate expense rows, not transfers",()=>{
    const p=localPlan("异常消费",undefined,now)!;
    const {stats,localRows}=analyzeAssistant([e({id:"a",total_amount:10}),e({id:"b",total_amount:10}),e({id:"c",total_amount:20}),e({id:"d",total_amount:1000}),e({type:"transfer",total_amount:2000})],p,"HKD",{},[],false,now);
    expect(stats.anomalies).toEqual({sample:4,large:1,duplicates:2});
    expect(stats.details).toEqual([]);expect(localRows).toHaveLength(3);
  });
});
