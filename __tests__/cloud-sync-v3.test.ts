import { describe, expect, it } from "vitest";
import { decideMeta, localMetaKey, sameMeta, validateMeta, type MetaBase, type MetaRemote } from "@/lib/db/meta-model";
import { acknowledgeExpense, fromRemoteExpense, resolveSyncMerge, sameExpenseContent, toRemoteExpense } from "@/lib/db/sync-mapper";
import { eligibleExpense } from "@/lib/db/sync";
import type { Expense } from "@/lib/types/expense";

const a={id:"acc",ledger_id:"local-default",type:"bank",name:"Bank",currency:"HKD",opening_balance:0,archived:false,created_at:"2026-12-20"};
const changed={...a,name:"Renamed"};
const other={...a,opening_balance:100};
const remote=(payload:Record<string,unknown>|null,revision=1):MetaRemote=>({user_id:"owner",kind:"accounts",record_id:"acc",revision,payload,deleted:payload===null});
const base:MetaBase={key:localMetaKey("owner","accounts","acc"),kind:"accounts",record_id:"acc",owner_id:"owner",revision:1,payload:a};

describe("Versioned cloud metadata",()=>{
  it("pushes a new account, but pulls server data onto a pristine device",()=>{
    expect(decideMeta("accounts",a,undefined,undefined)).toBe("push");
    expect(decideMeta("accounts",a,remote(changed),undefined,true)).toBe("pull");
    expect(decideMeta("accounts",a,remote(changed),undefined)).toBe("conflict");
  });
  it("acknowledges equivalent seed accounts despite clock differences",()=>{
    expect(sameMeta("accounts",a,{...a,created_at:"2026-12-25"})).toBe(true);
    expect(decideMeta("accounts",a,remote(a,2),base)).toBe("ack");
  });
  it("distinguishes one-sided changes and concurrent changes",()=>{
    expect(decideMeta("accounts",changed,remote(a),base)).toBe("push");
    expect(decideMeta("accounts",a,remote(changed,2),base)).toBe("pull");
    expect(decideMeta("accounts",changed,remote(other,2),base)).toBe("conflict");
  });
  it("propagates local and remote deletions without overwriting concurrent edits",()=>{
    expect(decideMeta("accounts",null,remote(a),base)).toBe("push");
    expect(decideMeta("accounts",a,remote(null,2),base)).toBe("pull");
    expect(decideMeta("accounts",changed,remote(null,2),base)).toBe("conflict");
    expect(decideMeta("accounts",a,remote(null),undefined,true)).toBe("pull");
  });
  it("isolates owner-specific bases and validates actual payloads",()=>{
    expect(localMetaKey("owner","accounts","acc")).not.toBe(localMetaKey("other","accounts","acc"));
    expect(validateMeta("accounts","acc",a)).toEqual(a);
    expect(()=>validateMeta("accounts","other",a)).toThrow();
    expect(()=>validateMeta("accounts","acc",{...a,ledger_id:"sandbox"})).toThrow();
    expect(()=>validateMeta("accounts","acc",{...a,opening_balance:"100"})).toThrow();
    expect(validateMeta("settings","preferences",{id:"preferences",primaryCurrency:"HKD",lang:"en",apiKey:"not-synced"})).toEqual({id:"preferences",primaryCurrency:"HKD",lang:"en"});
  });
});

const expense=(patch:Partial<Expense>={}):Expense=>({id:"e1",ledger_id:"local-default",user_id:"owner",account_id:"acc",merchant_name:"Cafe",transaction_date:"2026-12-24",type:"expense",total_amount:45,currency:"HKD",category:"food",items:[],notes:"",tags:[],receipt_image_path:null,status:"confirmed",sync_status:"pending",created_at:"2026-12-24T00:00:00Z",updated_at:"2026-12-24T00:00:00Z",version:2,...patch});
const saved=expense({sync_status:"synced",version:3,updated_at:"2026-12-24T01:00:00Z"});
describe("Cloud expense retries and conflict resolution",()=>{
  it("compares complete business fields",()=>{
    for(const patch of [{notes:"new"},{account_id:"other"},{type:"income" as const},{currency:"USD" as const},{tags:["tag"]},{is_deleted:true}])expect(sameExpenseContent(expense(patch),saved)).toBe(false);
    expect(sameExpenseContent(expense(),saved)).toBe(true);
  });
  it("does not keep cleared remote optional fields or stale receipt evidence",()=>{
    const local=expense({to_account_id:"acc2",parent_id:"parent",subcategory_id:"sub",receipt_image_path:"owner/old",local_image_id:"img", image_hash:"hash"});
    const row=toRemoteExpense(saved,"owner",null);
    expect(fromRemoteExpense(row,local)).toMatchObject({to_account_id:null,parent_id:null,subcategory_id:null,receipt_image_path:null,local_image_id:null});
  });
  it("never replaces an edit made during a network write",()=>{
    const sent=expense({sync_base_version:1});
    const edited={...sent,notes:"later edit",version:3,updated_at:"2026-12-24T00:01:00Z"};
    expect(acknowledgeExpense(edited,sent,saved)).toMatchObject({notes:"later edit",sync_base_version:3,version:4,sync_status:"pending"});
  });
  it("distinguishes local edits after remote deletion from clean deletion",()=>{
    expect(resolveSyncMerge(expense(),saved,true).action).toBe("conflict");
    expect(resolveSyncMerge(expense({sync_status:"synced"}),saved,true).action).toBe("delete_local");
    expect(resolveSyncMerge(expense({is_deleted:true}),saved,true).action).toBe("delete_local");
  });
  it("excludes sample, foreign, and unextracted data",()=>{
    expect(eligibleExpense(expense(),"owner")).toBe(true);
    expect(eligibleExpense(expense({ledger_id:"sandbox"}),"owner")).toBe(false);
    expect(eligibleExpense(expense({user_id:"other"}),"owner")).toBe(false);
    expect(eligibleExpense(expense({sync_status:"pending_extract"}),"owner")).toBe(false);
  });
});
