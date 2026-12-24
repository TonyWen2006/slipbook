import { z } from "zod";
import { CURRENCIES, EXPENSE_CATEGORIES } from "@/lib/types/expense";

export const META_KINDS = ["accounts","categories","budgets","rules","statement_txns","monthly_closures","reports","settings"] as const;
export type MetaKind = typeof META_KINDS[number];
export type MetaPayload = Record<string,unknown> | null;
export interface MetaRemote { user_id:string; kind:MetaKind; record_id:string; revision:number; payload:MetaPayload; deleted:boolean; }
export interface MetaBase { key:string; owner_id:string; kind:MetaKind; record_id:string; revision:number; payload:MetaPayload; }
export interface MetaConflict { key:string; owner_id:string; kind:MetaKind; record_id:string; local_payload:MetaPayload; remote:MetaRemote; detected_at:string; }
export interface MetaChange { kind:MetaKind; record_id:string; expected_revision:number; payload:MetaPayload; }
export const metaKey=(kind:MetaKind,id:string)=>JSON.stringify([kind,id]);
export const localMetaKey=(owner:string,kind:MetaKind,id:string)=>JSON.stringify([owner,kind,id]);

const id=z.string().min(1).max(250), text=z.string(), number=z.number().finite(), currency=z.enum(CURRENCIES), category=z.enum(EXPENSE_CATEGORIES);
const ledger=z.string().min(1).refine(x=>x!=="sandbox");
const schemas:Record<MetaKind,z.ZodType> = {
  accounts:z.object({id,ledger_id:ledger,name:text,type:z.enum(["cash","bank","credit","ewallet"]),currency,opening_balance:number,statement_day:z.number().int().min(1).max(31).optional(),due_day:z.number().int().min(1).max(31).optional(),payment_due_date:z.iso.date().optional(),archived:z.boolean(),created_at:text}),
  categories:z.object({id,ledger_id:ledger,parent_id:id.nullable(),key:category,name:text,name_en:text,kind:z.enum(["expense","income"]),color:text,is_builtin:z.boolean(),archived:z.boolean().optional()}),
  budgets:z.object({id,category:z.union([z.literal("total"),category]),monthly_limit:number.nonnegative(),currency,rollover:z.boolean().optional(),updated_at:text}),
  rules:z.object({id,name:text,priority:number,enabled:z.boolean(),when:z.object({merchantContains:text.optional(),amountMin:number.optional(),amountMax:number.optional(),accountId:id.optional()}),then:z.object({category:category.optional(),subcategoryId:id.optional(),addTags:z.array(text).optional(),accountId:id.optional()}),created_at:text}),
  statement_txns:z.object({id,ledger_id:ledger,account_id:id,txn_time:text,merchant:text,amount:number.positive(),currency,direction:z.enum(["in","out"]),source:z.enum(["alipay","wechat","bank_csv","manual"]),external_id:text,matched_expense_id:id.nullable().optional(),matched_expense_ids:z.array(id).optional(),match_reason:text.optional(),match_score:number.optional(),match_status:z.enum(["unmatched","matched","pending","ignored"]),import_batch_id:id,raw_note:text.optional(),suggested_type:z.enum(["expense","income","refund","transfer"]).optional(),created_at:text}),
  monthly_closures:z.object({month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),total_count:number.nonnegative(),matched_count:number.nonnegative(),missing_receipt_count:number.nonnegative(),missing_receipt_amount:number.nonnegative(),evidence_coverage_pct:number.min(0).max(100),currency,unresolved_ids:z.array(id),notes:text.optional(),closed_at:text}),
  reports:z.object({id,period_type:z.enum(["weekly","monthly"]),period_label:text,summary_json:text,insight_text:text,created_at:text}),
  settings:z.object({id:z.literal("preferences"),primaryCurrency:currency,lang:z.enum(["zh","en"])}),
};

export function validateMeta(kind:MetaKind,recordId:string,value:MetaPayload):MetaPayload{
  if(value===null)return null;
  const parsed=schemas[kind].parse(value) as Record<string,unknown>;
  if((kind==="monthly_closures"?parsed.month:parsed.id)!==recordId)throw new Error("Metadata record ID mismatch.");
  return parsed;
}

function normalized(value:unknown):unknown{
  if(Array.isArray(value))return value.map(normalized);
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,normalized(v)]));
  return value;
}
export function sameMeta(kind:MetaKind,a:MetaPayload,b:MetaPayload):boolean{
  // Fresh devices seed identical default accounts with different timestamps.
  const comparable=(v:MetaPayload)=>kind==="accounts"&&v?Object.fromEntries(Object.entries(v).filter(([k])=>k!=="created_at")):v;
  return JSON.stringify(normalized(comparable(a)))===JSON.stringify(normalized(comparable(b)));
}

export type MetaDecision="none"|"push"|"pull"|"ack"|"conflict";
/** Three-way merge against the last acknowledged server revision. Never use device clocks. */
export function decideMeta(kind:MetaKind,local:MetaPayload,remote:MetaRemote|undefined,base:MetaBase|undefined,pristine=false):MetaDecision{
  if(!remote)return base?"none":local===null?"none":"push";
  const other=remote.payload;
  if(sameMeta(kind,local,other))return "ack";
  if(!base){
    if(local===null||pristine)return "pull";
    return "conflict";
  }
  if(remote.revision<base.revision)return "none";
  const localChanged=!sameMeta(kind,local,base.payload);
  const remoteChanged=remote.revision!==base.revision||!sameMeta(kind,other,base.payload);
  if(!localChanged)return "pull";
  if(!remoteChanged)return "push";
  return "conflict";
}
