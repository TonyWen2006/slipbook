"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { db, DEFAULT_ACCOUNTS, BUILTIN_CATEGORIES } from "@/lib/db/dexie";
import { INCOME_CATEGORIES } from "@/lib/income";
import { getPrimaryCurrency, setPrimaryCurrency } from "@/lib/exchange-rates";
import type { Currency } from "@/lib/types/expense";
import { META_KINDS, decideMeta, localMetaKey, metaKey, sameMeta, validateMeta, type MetaBase, type MetaChange, type MetaConflict, type MetaKind, type MetaPayload, type MetaRemote } from "./meta-model";

const DEVICE_OWNER="device-owner";
const META_PAGE=500;
const META_BATCH=100;

export async function bindSyncDevice(owner:string):Promise<void>{
  await db.transaction("rw",db.sync_state,db.expenses,async()=>{
    const bound=await db.sync_state.get(DEVICE_OWNER);
    if(bound&&bound.value!==owner)throw new Error("This browser has another account's local ledger. Export your data, then use a fresh browser profile for this account.");
    const foreign=await db.expenses.filter(e=>e.ledger_id!=="sandbox"&&e.user_id!=="local"&&e.user_id!==owner).count();
    if(foreign)throw new Error("Another account's records exist in this browser. Cloud sync is paused to protect them.");
    if(!bound)await db.sync_state.put({key:DEVICE_OWNER,value:owner});
  });
}

export async function assertSyncOwner(owner:string):Promise<void>{
  if((await db.sync_state.get(DEVICE_OWNER))?.value!==owner)throw new Error("Local account changed; sync stopped.");
}

async function requireMetaActive(owner:string){
  await assertSyncOwner(owner);
  if(localStorage.getItem("rt_cloud_sync_enabled_v2:"+owner)!=="true")throw new Error("Cloud sync was paused.");
}

function preferences():MetaPayload{
  return {id:"preferences",primaryCurrency:getPrimaryCurrency(),lang:localStorage.getItem("receipt_tracker_lang")==="en"?"en":"zh"};
}
function tableFor(kind:MetaKind){return kind==="settings"?db.sync_state:db.table<Record<string,unknown>,string>(kind);}
function idOf(kind:MetaKind,row:Record<string,unknown>){return String(kind==="monthly_closures"?row.month:row.id);}
function inScope(row:Record<string,unknown>){return row.ledger_id!=="sandbox";}
async function readLocal(kind:MetaKind,id:string):Promise<MetaPayload>{
  if(kind==="settings")return preferences();
  const row=await db.table<Record<string,unknown>,string>(kind).get(id);
  return row&&inScope(row)?validateMeta(kind,id,row):null;
}
async function applyLocal(kind:MetaKind,id:string,payload:MetaPayload):Promise<void>{
  if(kind==="settings"){
    if(!payload)return;
    setPrimaryCurrency(payload.primaryCurrency as Currency);
    localStorage.setItem("receipt_tracker_lang",String(payload.lang));
    window.dispatchEvent(new Event("rt-settings-changed"));
    return;
  }
  const table=db.table<Record<string,unknown>,string>(kind);
  if(payload===null)await table.delete(id);else await table.put(payload);
}
function pristine(kind:MetaKind,id:string,payload:MetaPayload):boolean{
  if(!payload)return true;
  if(kind==="accounts"){
    const seed=DEFAULT_ACCOUNTS.find(a=>a.id===id);
    return Boolean(seed&&sameMeta(kind,payload,{...seed,created_at:payload.created_at}));
  }
  if(kind==="categories"){
    const seed=[...BUILTIN_CATEGORIES,...INCOME_CATEGORIES].find(c=>c.id===id);
    return Boolean(seed&&sameMeta(kind,payload,{...seed}));
  }
  return kind==="settings"&&!localStorage.getItem("rt_primary_currency_v2")&&!localStorage.getItem("receipt_tracker_lang");
}
function checkedRemote(row:MetaRemote,owner:string):MetaRemote{
  if(row.user_id!==owner||!META_KINDS.includes(row.kind)||!Number.isSafeInteger(row.revision)||row.revision<1||row.deleted!==(row.payload===null))throw new Error("Invalid cloud metadata response.");
  return {...row,payload:validateMeta(row.kind,row.record_id,row.payload)};
}
function asBase(row:MetaRemote):MetaBase{
  return {key:localMetaKey(row.user_id,row.kind,row.record_id),owner_id:row.user_id,kind:row.kind,record_id:row.record_id,revision:row.revision,payload:row.payload};
}
export async function syncMetadata(supabase:SupabaseClient,owner:string):Promise<{pushed:number;pulled:number;conflicts:number}>{
  await requireMetaActive(owner);
  const remote=new Map<string,MetaRemote>();
  for(let offset=0;;offset+=META_PAGE){
    const result=await supabase.from("slipbook_sync_records").select("user_id,kind,record_id,revision,payload,deleted").eq("user_id",owner).order("kind").order("record_id").range(offset,offset+META_PAGE-1);
    if(result.error)throw new Error("Cloud metadata unavailable: "+result.error.message);
    for(const value of result.data??[]){const row=checkedRemote(value,owner);remote.set(metaKey(row.kind,row.record_id),row);}
    if((result.data?.length??0)<META_PAGE)break;
    if(offset>=50_000)throw new Error("Metadata sync exceeds supported page count.");
  }
  const bases=await db.sync_meta_base.where("owner_id").equals(owner).toArray();
  const baseMap=new Map(bases.map(b=>[metaKey(b.kind,b.record_id),b]));
  const keys=new Map<string,{kind:MetaKind;id:string}>();
  for(const row of remote.values())keys.set(metaKey(row.kind,row.record_id),{kind:row.kind,id:row.record_id});
  for(const base of bases)keys.set(metaKey(base.kind,base.record_id),{kind:base.kind,id:base.record_id});
  for(const kind of META_KINDS){
    if(kind==="settings"){keys.set(metaKey(kind,"preferences"),{kind,id:"preferences"});continue;}
    const rows=await db.table<Record<string,unknown>,string>(kind).toArray();
    for(const row of rows.filter(inScope)){const id=idOf(kind,row);keys.set(metaKey(kind,id),{kind,id});}
  }
  const changes:MetaChange[]=[];
  let pulled=0,pushed=0;
  for(const [key,{kind,id}] of keys){
    const server=remote.get(key),base=baseMap.get(key),localKey=localMetaKey(owner,kind,id);
    await db.transaction("rw",[...new Set([tableFor(kind),db.sync_state,db.sync_meta_base,db.sync_meta_conflicts])],async()=>{
      await requireMetaActive(owner);
      const local=await readLocal(kind,id);
      const decision=decideMeta(kind,local,server,base,pristine(kind,id,local));
      // A pending conflict is refreshed on later sync rather than resolved silently;
      // identical payloads are safe to acknowledge.
      if(decision==="conflict"&&server){
        await db.sync_meta_conflicts.put({key:localKey,owner_id:owner,kind,record_id:id,local_payload:local,remote:server,detected_at:new Date().toISOString()});
      }else if(decision==="pull"&&server){
        await applyLocal(kind,id,server.payload);
        await db.sync_meta_base.put(asBase(server));await db.sync_meta_conflicts.delete(localKey);pulled++;
      }else if(decision==="ack"&&server){
        await db.sync_meta_base.put(asBase(server));await db.sync_meta_conflicts.delete(localKey);
      }else if(decision==="push"){
        if(await db.sync_meta_conflicts.get(localKey))return;
        changes.push({kind,record_id:id,expected_revision:server?.revision??0,payload:local});
      }
    });
  }
  for(let offset=0;offset<changes.length;offset+=META_BATCH){
    await requireMetaActive(owner);
    const chunk=changes.slice(offset,offset+META_BATCH);
    const result=await supabase.rpc("slipbook_apply_metadata",{p_changes:chunk});
    if(result.error)throw new Error("Metadata push failed: "+result.error.message);
    const acknowledged=(result.data??[]).map((row:MetaRemote)=>checkedRemote(row,owner)) as MetaRemote[];
    await db.transaction("rw",db.sync_state,db.sync_meta_base,async()=>{
      await requireMetaActive(owner);
      // The current local data can have changed mid-flight. Only update its base,
      // never replace the actual local record with the acknowledged stale payload.
      await db.sync_meta_base.bulkPut(acknowledged.map(asBase));
    });
    pushed+=acknowledged.length;
    if(acknowledged.length!==chunk.length)throw new Error("Cloud metadata changed during sync. Retry to review the latest conflict.");
  }
  return {pushed,pulled,conflicts:await db.sync_meta_conflicts.where("owner_id").equals(owner).count()};
}

export async function resolveMetadataConflict(owner:string,conflict:MetaConflict,choice:"local"|"remote"):Promise<void>{
  if(conflict.owner_id!==owner)throw new Error("Wrong cloud account.");
  await db.transaction("rw",[...new Set([tableFor(conflict.kind),db.sync_state,db.sync_meta_conflicts,db.sync_meta_base])],async()=>{
    await assertSyncOwner(owner);
    const fresh=await db.sync_meta_conflicts.get(conflict.key);
    const local=await readLocal(conflict.kind,conflict.record_id);
    if(!fresh||fresh.remote.revision!==conflict.remote.revision||!sameMeta(conflict.kind,local,conflict.local_payload))throw new Error("Record changed; review the current conflict again.");
    if(choice==="remote")await applyLocal(conflict.kind,conflict.record_id,conflict.remote.payload);
    await db.sync_meta_base.put(asBase(conflict.remote));
    await db.sync_meta_conflicts.delete(conflict.key);
  });
}
