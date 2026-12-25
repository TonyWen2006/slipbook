import { afterEach, describe, expect, it, vi } from "vitest";
import { aiFailure, parseModelJson, readRequestJson, requestAIContent } from "@/lib/ai-response";
import { resolveTextProvider } from "@/lib/ai-provider";
import { computeTwoWayReconciliation } from "@/lib/reconciliation";
import type { Expense, StatementTxn } from "@/lib/types/expense";

const config={provider:"deepseek" as const,apiKey:"test-key",baseUrl:"https://example.test/",model:"test"};
const stub=(r:Response)=>vi.fn(async()=>r) as unknown as typeof fetch;
afterEach(()=>vi.unstubAllEnvs());

describe("AI response contract",()=>{
  it("sets friendly typed failures for HTML gateways and malformed success bodies",async()=>{
    await expect(requestAIContent(config,{},100,stub(new Response("<html>upstream credentials</html>",{status:504})))).rejects.toMatchObject({status:504});
    await expect(requestAIContent(config,{},100,stub(new Response("<html>bad response</html>")))).rejects.toMatchObject({status:502});
    await expect(requestAIContent(config,{},100,stub(Response.json({error:{message:"secret"}},{status:401})))).rejects.toMatchObject({status:502,message:"AI provider request failed (HTTP 401). Please try again later."});
  });
  it("never accepts a truncated or empty completion",async()=>{
    await expect(requestAIContent(config,{},100,stub(Response.json({choices:[{finish_reason:"length",message:{content:'{"expenses":[]}'}}]})))).rejects.toMatchObject({status:422});
    await expect(requestAIContent(config,{},100,stub(Response.json({choices:[{message:{content:""}}]})))).rejects.toMatchObject({status:502});
    expect(()=>parseModelJson('{"expenses":[{"amount":1},')).toThrow();
    expect(()=>parseModelJson('[{"amount":1},')).toThrow();
    expect(parseModelJson('```json\n{"expenses":[]}\n```')).toEqual({expenses:[]});
  });
  it("returns 400 for malformed input and 504 for timeout",async()=>{
    await expect(readRequestJson(new Request("https://example.test",{method:"POST",body:"bad JSON"}))).rejects.toMatchObject({status:400});
    const timeout=vi.fn(async()=>{throw new DOMException("timeout","TimeoutError");}) as unknown as typeof fetch;
    await expect(requestAIContent(config,{},100,timeout)).rejects.toMatchObject({status:504});
    expect(aiFailure(new Error("internal secret"))).toEqual({status:500,error:"Unexpected service error. Please try again."});
  });
  it("allows independent explicit text provider and model while preserving legacy default",()=>{
    vi.stubEnv("DEEPSEEK_API_KEY","fake-deepseek");vi.stubEnv("DASHSCOPE_API_KEY","fake-dashscope");vi.stubEnv("DEEPSEEK_VISION_MODEL","legacy-model");vi.stubEnv("DEEPSEEK_TEXT_MODEL","");vi.stubEnv("TEXT_PROVIDER","");
    expect(resolveTextProvider()).toMatchObject({provider:"deepseek",model:"legacy-model"});
    vi.stubEnv("TEXT_PROVIDER","dashscope");vi.stubEnv("DASHSCOPE_TEXT_MODEL","text-only");expect(resolveTextProvider()).toMatchObject({provider:"dashscope",model:"text-only"});
    vi.stubEnv("DASHSCOPE_API_KEY","");expect(resolveTextProvider()).toBeNull();
  });
});

const expense=(patch:Partial<Expense>):Expense=>({id:"e",user_id:"local",ledger_id:"local-default",type:"expense",account_id:"bank",merchant_name:"Coffee",total_amount:50,transaction_date:"2026-12-24",currency:"HKD",category:"food",items:[],notes:"",tags:[],receipt_image_path:null,status:"confirmed",sync_status:"local_only",created_at:"",updated_at:"",...patch});
const txn=(patch:Partial<StatementTxn>):StatementTxn=>({id:"s",ledger_id:"local-default",account_id:"bank",txn_time:"2026-12-24",merchant:"Coffee",amount:50,currency:"HKD",direction:"out",source:"bank_csv",external_id:"ref",match_status:"unmatched",import_batch_id:"b",created_at:"",...patch});
describe("sparse reconciliation",()=>{
  it("keeps historical confirmed links and scores only nearby dates in large ledgers",()=>{
    const old=Array.from({length:2500},(_,i)=>expense({id:`old-${i}`,transaction_date:"2025-01-01"}));
    const exact=expense({id:"exact"});const next=expense({id:"next",transaction_date:"2026-12-25",total_amount:100});
    const results=computeTwoWayReconciliation([txn({id:"locked",match_status:"matched",matched_expense_id:"old-0"}),txn({id:"a"}),txn({id:"b",txn_time:"2026-12-25",amount:100})],[...old,exact,next]).statementResults;
    expect(results.map(r=>r.bestExpense?.id)).toEqual(["old-0","exact","next"]);expect(results[0].confirmed).toBe(true);
  });
  it("handles rectangular and separate date components without reusing a receipt",()=>{
    const rows=[txn({id:"a"}),txn({id:"b"}),txn({id:"c",txn_time:"2026-08-01",amount:77})];
    const ex=[expense({id:"one"}),expense({id:"two",transaction_date:"2026-08-01",total_amount:77})];
    const result=computeTwoWayReconciliation(rows,ex).statementResults;
    expect(result.filter(r=>r.bestExpense?.id==="one")).toHaveLength(1);expect(result[2].bestExpense?.id).toBe("two");
  });
});
