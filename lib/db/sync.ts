"use client";

import { db, getLocalImageBlob } from "@/lib/db/dexie";
import {
  acknowledgeExpense,
  sameExpenseContent,
  canPushAgainstRemote,
  fromRemoteExpense,
  resolveSyncMerge,
  toRemoteExpense,
  type RemoteExpenseRow,
} from "@/lib/db/sync-mapper";
import { bindSyncDevice, assertSyncOwner, syncMetadata } from "@/lib/db/meta-sync";
import { computeBlobSha256 } from "@/lib/duplicate-detection";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAiEndpoint } from "@/lib/api-client";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import { resolveStatementAccount, resolveTransferAccounts } from "@/lib/statement-flow";
import { extractedType, incomeCategoryId } from "@/lib/income";
import type { Expense, ReceiptExtractionResult } from "@/lib/types/expense";
import { getTodayISO } from "@/lib/types/expense";
import { createFxSnapshot } from "@/lib/ledger-money";
import { getCachedExchangeRates, getPrimaryCurrency } from "@/lib/exchange-rates";

const LAST_SYNCED_KEY = "rt_last_synced_at_v4";
const RECEIPT_BUCKET = "receipts";
const PULL_PAGE_SIZE = 500;
interface SyncCursor { updated_at: string; id: string; full_at?: number; }
const cursorKey=(owner:string)=>"expense-cursor:"+owner;
async function readCursor(owner:string):Promise<SyncCursor|null>{
  try{const item=await db.sync_state.get(cursorKey(owner));return item?JSON.parse(item.value):null;}catch{return null;}
}
export interface SyncResult {
  pushed:number;pulled:number;conflicts:number;extractedOffline:number;
  metadataPushed?:number;metadataPulled?:number;metadataConflicts?:number;imagesCached?:number;error?:string;
}
export function getLastSyncedAt(owner="local"):string|null{
  if(typeof window==="undefined"||owner==="local")return null;
  return localStorage.getItem(LAST_SYNCED_KEY+":"+owner);
}
const extractionFlights = new Map<string,Promise<number>>();
export function processOfflineExtractions(userId = "local", ledgerId = "local-default"): Promise<number> {
  const key=JSON.stringify([userId,ledgerId]);
  const existing=extractionFlights.get(key);
  if(existing)return existing;
  const run=()=>drainOfflineExtractions(userId,ledgerId);
  // Reconnect and foreground events may overlap, including across tabs. A
  // billable OCR request should only be started by one worker per ledger.
  const flight=(typeof navigator!=="undefined"&&navigator.locks
    ?Promise.resolve(navigator.locks.request("slipbook-offline-extract:"+key,{ifAvailable:true},lock=>lock?run():Promise.resolve(0)))
    :run()).finally(()=>extractionFlights.delete(key));
  extractionFlights.set(key,flight);
  return flight;
}
async function drainOfflineExtractions(userId: string, ledgerId: string): Promise<number> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return 0;

  const pending = await db.expenses
    .where("sync_status")
    .equals("pending_extract")
    .filter((e) => (e.ledger_id ?? "local-default") === ledgerId && (e.user_id === "local" || e.user_id === userId))
    .toArray();

  let count = 0;
  for (const exp of pending) {
    if (!exp.local_image_id) continue;
    const blob = await getLocalImageBlob(exp.local_image_id);
    if (!blob) continue;

    try {
      const dataUrl = await blobToDataUrl(blob);
      const res = await fetchAiEndpoint("/api/receipts/extract", {
        imageBase64: dataUrl,
      });
      const json = await res.json();
      if (!res.ok || !json.success) continue;

      const list: ReceiptExtractionResult[] = json.data?.expenses ?? [];
      if (list.length === 0) continue;

      const accounts=await db.accounts.toArray();
      const statementId=resolveStatementAccount(list,accounts);
      const cached = getCachedExchangeRates();
      const now = new Date().toISOString();
      // The original receipt remains shared by all extracted rows. Recheck inside
      // the transaction so a second tab/retry cannot duplicate confirmed results.
      const created = await db.transaction("rw", db.expenses, db.sync_queue, async () => {
        const current = await db.expenses.get(exp.id);
        if (!current || current.sync_status !== "pending_extract") return 0;
        const rows = list.map((item, index) => ({
          ...current,
          id: index === 0 ? current.id : crypto.randomUUID(),
          type: extractedType(item),
          ...(extractedType(item)==="transfer"?resolveTransferAccounts(statementId,item.statement_direction??"unknown"):(statementId?{account_id:statementId}:{})),
          merchant_name: item.merchant_name || current.merchant_name,
          transaction_date: item.date || current.transaction_date || getTodayISO(),
          total_amount: item.total_amount,
          currency: item.currency,
          ...createFxSnapshot(item.total_amount, item.currency, getPrimaryCurrency(), cached.rates, cached.date),
          category: item.category,
          category_id: extractedType(item)==="income" ? incomeCategoryId(item.income_category) : `cat-${item.category}`,
          items: item.items,
          is_warranty: Boolean(item.is_warranty),
          warranty_months: item.warranty_months || 0,
          status: "draft" as const,
          sync_status: "local_only" as const,
          tags: [...new Set([...current.tags.filter((tag) => tag !== "offline-pending"), "offline-reviewed", ...(item.confidence !== "high" || item.uncertain_fields.length ? ["low-confidence"] : []), ...(item.uncertain_fields.includes("type")?["type-uncertain"]:[])])],
          created_at: index === 0 ? current.created_at : now,
          updated_at: now,
        }));
        await db.expenses.bulkPut(rows);
        await db.sync_queue.where("entity_id").equals(current.id).delete();
        return rows.length;
      });
      count += created;
    } catch {
      // Retain pending_extract for next retry
    }
  }

  return count;
}

/** A single sync per browser profile, including multiple tabs where Web Locks exists. */
let syncInFlight:Promise<SyncResult>|null=null;
const emptyResult=():SyncResult=>({pushed:0,pulled:0,conflicts:0,extractedOffline:0});
export function syncWithSupabase(extractOffline=true):Promise<SyncResult>{
  if(!syncInFlight){
    const run=()=>performSync(extractOffline);
    syncInFlight=(typeof navigator!=="undefined"&&navigator.locks
      ?Promise.resolve(navigator.locks.request("slipbook-cloud-sync",{ifAvailable:true},lock=>lock?run():Promise.resolve({...emptyResult(),error:"Sync is running in another tab."})))
      :run()).finally(()=>{syncInFlight=null;});
  }
  return syncInFlight!;
}
function syncEnabled(owner:string){
  return localStorage.getItem("rt_cloud_sync_enabled_v2:"+owner)==="true";
}
async function requireActive(owner:string){
  await assertSyncOwner(owner);if(!syncEnabled(owner))throw new Error("Cloud sync was paused.");
}
export function eligibleExpense(exp:Expense,owner:string):boolean{
  return exp.ledger_id!=="sandbox"&&(exp.user_id===owner||exp.user_id==="local")&&
    (exp.sync_status==="pending"||exp.sync_status==="local_only")&&
    (exp.status==="confirmed"||Boolean(exp.account_id)||Boolean(exp.is_deleted))&&
    /^\d{4}-\d{2}-\d{2}$/.test(exp.transaction_date)&&Number.isFinite(exp.total_amount)&&exp.total_amount>=0;
}
const message=(err:unknown)=>err instanceof Error?err.message:"Sync failed";
async function recordConflict(exp:Expense,remote:Expense,reason:string){
  await db.transaction("rw",db.expenses,db.sync_conflicts,async()=>{
    const current=await db.expenses.get(exp.id);
    if(current&&(current.user_id===remote.user_id||current.user_id==="local")){
      await db.sync_conflicts.put({id:"conflict-"+current.id,expense_id:current.id,local_snapshot:current,remote_snapshot:remote,reason,detected_at:new Date().toISOString()});
    }
  });
}
async function acknowledge(sent:Expense,row:RemoteExpenseRow,uploaded=false){
  const saved=fromRemoteExpense(row,sent);
  if(uploaded)saved.local_image_id=sent.local_image_id;
  await db.transaction("rw",db.expenses,db.sync_queue,db.sync_conflicts,async()=>{
    const current=await db.expenses.get(sent.id);if(!current)return;
    const next=acknowledgeExpense(current,sent,saved);
    if(next===null)await db.expenses.delete(sent.id);else await db.expenses.put(next);
    if(next===null||next.sync_status==="synced"){
      await db.sync_queue.where("entity_id").equals(sent.id).delete();
      await db.sync_conflicts.delete("conflict-"+sent.id);
    }
  });
}

async function pushExpenses(supabase:SupabaseClient,owner:string,result:SyncResult,errors:string[]){
  const rows=await db.expenses.filter(e=>eligibleExpense(e,owner)).toArray();
  const conflicted=new Set((await db.sync_conflicts.toArray()).map(c=>c.expense_id));
  const candidates=rows.filter(e=>!conflicted.has(e.id));
  const remoteMap=new Map<string,RemoteExpenseRow>();
  // One remote lookup per chunk, rather than one lookup for every pending record.
  for(let i=0;i<candidates.length;i+=100){
    await requireActive(owner);
    const {data,error}=await supabase.from("expenses").select("*").eq("user_id",owner).in("id",candidates.slice(i,i+100).map(e=>e.id));
    if(error)throw new Error(error.message);
    for(const row of data??[])remoteMap.set(row.id,row as RemoteExpenseRow);
  }
  const uploads=new Map<string,Promise<{path:string;hash:string}>>();
  const upload=async(exp:Expense)=>{
    const id=exp.local_image_id!;
    let pending=uploads.get(id);
    if(!pending){
      pending=(async()=>{
        const blob=await getLocalImageBlob(id);
        if(!blob)throw new Error("Receipt image missing; entry remains pending.");
        const hash=await computeBlobSha256(blob);
        if(exp.image_hash&&/^[a-f0-9]{64}$/i.test(exp.image_hash)&&exp.image_hash!==hash)throw new Error("Receipt image hash mismatch.");
        const ext=blob.type.includes("jpeg")?"jpg":blob.type.includes("png")?"png":"webp";
        const path=owner+"/blobs/"+hash+"."+ext;
        const {error}=await supabase.storage.from(RECEIPT_BUCKET).upload(path,blob,{contentType:blob.type||"image/webp",upsert:true});
        if(error)throw new Error(error.message);
        return {path,hash};
      })();
      uploads.set(id,pending);
    }
    return pending;
  };
  const pushOne=async(exp:Expense)=>{
    try{
      await requireActive(owner);
      const remoteRow=remoteMap.get(exp.id);
      // Mark the exact snapshot pending before starting network IO, so a concurrent
      // local delete cannot accidentally discard the only tombstone.
      const stillCurrent=await db.transaction("rw",db.expenses,async()=>{const current=await db.expenses.get(exp.id);if(!current||current.version!==exp.version||current.updated_at!==exp.updated_at)return false;await db.expenses.update(exp.id,{sync_status:"pending"});return true;});
      if(!stillCurrent)return;
      if(remoteRow){
        const remote=fromRemoteExpense(remoteRow,exp);
        if(sameExpenseContent(exp,remote)&&(!exp.local_image_id||Boolean(remote.receipt_image_path)||exp.is_deleted)){await acknowledge(exp,remoteRow);result.pushed++;return;}
        if(!canPushAgainstRemote(exp,remote)){await recordConflict(exp,remote,"Server changed or local base version is unknown");return;}
      }else if(exp.sync_base_version!==undefined){
        // A previously acknowledged cloud row disappeared (not an ordinary tombstone).
        throw new Error("Previously synced record is missing from cloud; local copy retained.");
      }
      if(exp.is_deleted&&!remoteRow){
        await db.transaction("rw",db.expenses,db.sync_queue,async()=>{
          const current=await db.expenses.get(exp.id);
          if(current&&current.is_deleted&&current.version===exp.version&&current.updated_at===exp.updated_at){
            await db.expenses.delete(exp.id);await db.sync_queue.where("entity_id").equals(exp.id).delete();
          }
        });result.pushed++;return;
      }
      let remotePath=exp.receipt_image_path,hash=exp.image_hash,uploaded=false;
      if(remotePath&&!remotePath.startsWith(owner+"/"))throw new Error("Receipt belongs to another account.");
      if(!exp.is_deleted&&!remotePath&&exp.local_image_id){const stored=await upload(exp);remotePath=stored.path;hash=stored.hash;uploaded=true;}
      const payload:Partial<RemoteExpenseRow>=toRemoteExpense({...exp,image_hash:hash},owner,remotePath);
      delete payload.updated_at; // server timestamps; never advance pull cursor from a device clock
      if(!payload.created_at||!Number.isFinite(Date.parse(payload.created_at)))delete payload.created_at;
      if(remoteRow)delete payload.created_at;
      const response=remoteRow
        ?await supabase.from("expenses").update({...payload,version:Math.max(exp.version??1,Number(remoteRow.version)+1)}).eq("id",exp.id).eq("user_id",owner).eq("version",remoteRow.version).eq("updated_at",remoteRow.updated_at).select("*").maybeSingle()
        :await supabase.from("expenses").insert(payload).select("*").single();
      if(response.error)throw new Error(response.error.message);
      if(!response.data)throw new Error("Concurrent cloud update; retry to review conflict.");
      await acknowledge(exp,response.data as RemoteExpenseRow,uploaded);result.pushed++;
    }catch(err){errors.push(message(err));}
  };
  // Parents must precede refunds. Bounded concurrent writes keep network latency low.
  for(const group of [candidates.filter(e=>!e.parent_id),candidates.filter(e=>e.parent_id)]){
    for(let i=0;i<group.length;i+=4)await Promise.all(group.slice(i,i+4).map(pushOne));
  }
}

async function pullExpenses(supabase:SupabaseClient,owner:string,result:SyncResult){
  const prior=await readCursor(owner);
  const full=!prior||Date.now()-(prior.full_at??0)>86400000;
  // Re-read a bounded overlap to catch late commits and clock granularity ties.
  let cursor:SyncCursor|null=full?null:{updated_at:new Date(Date.parse(prior!.updated_at)-120000).toISOString(),id:"00000000-0000-0000-0000-000000000000"};
  const fullAt=full?Date.now():prior?.full_at;
  for(let page=0;page<40;page++){
    await requireActive(owner);
    let query=supabase.from("expenses").select("*").eq("user_id",owner).order("updated_at").order("id").limit(PULL_PAGE_SIZE);
    if(cursor)query=query.or(`updated_at.gt.${cursor.updated_at},and(updated_at.eq.${cursor.updated_at},id.gt.${cursor.id})`);
    const {data,error}=await query;if(error)throw new Error(error.message);
    const batch=(data??[]) as RemoteExpenseRow[];
    await db.transaction("rw",db.expenses,db.sync_conflicts,db.sync_queue,db.sync_state,async()=>{
      await requireActive(owner);
      const locals=await db.expenses.bulkGet(batch.map(r=>r.id));
      for(let i=0;i<batch.length;i++){
        const row=batch[i],local=locals[i];
        if(row.user_id!==owner||row.ledger_id==="sandbox"||local?.ledger_id==="sandbox"||(local&&local.user_id!==owner&&local.user_id!=="local"))continue;
        const remote=fromRemoteExpense(row,local);
        const decision=resolveSyncMerge(local,remote,Boolean(row.deleted_at));
        if(decision.action==="delete_local"){
          await db.expenses.delete(row.id);await db.sync_queue.where("entity_id").equals(row.id).delete();await db.sync_conflicts.delete("conflict-"+row.id);if(local)result.pulled++;
        }else if(decision.action==="apply_remote"){
          await db.expenses.put(remote);await db.sync_queue.where("entity_id").equals(row.id).delete();await db.sync_conflicts.delete("conflict-"+row.id);result.pulled++;
        }else if(decision.action==="conflict"&&local){
          await db.sync_conflicts.put({id:"conflict-"+row.id,expense_id:row.id,local_snapshot:local,remote_snapshot:remote,reason:decision.reason,detected_at:new Date().toISOString()});
        }
      }
      const last=batch.at(-1);
      if(last){
        cursor={updated_at:last.updated_at,id:last.id,full_at:fullAt};
        await db.sync_state.put({key:cursorKey(owner),value:JSON.stringify(cursor)});
      }else if(full&&prior){
        await db.sync_state.put({key:cursorKey(owner),value:JSON.stringify({...prior,full_at:fullAt})});
      }
    });
    if(batch.length<PULL_PAGE_SIZE)return;
  }
  throw new Error("Large cloud ledger: additional pages remain for next sync.");
}

async function cacheCloudImages(supabase:SupabaseClient,owner:string):Promise<number>{
  const rows=await db.expenses.filter(e=>e.user_id===owner&&e.sync_status==="synced"&&!e.is_deleted&&Boolean(e.receipt_image_path?.startsWith(owner+"/"))&&!e.local_image_id).limit(20).toArray();
  let count=0;
  for(const exp of rows){
    await requireActive(owner);
    const path=exp.receipt_image_path!;
    try{
      let image=exp.image_hash?await db.receipt_images.where("sha256").equals(exp.image_hash).first():undefined;
      if(!image){
        const {data,error}=await supabase.storage.from(RECEIPT_BUCKET).download(path);
        if(error||!data)continue;
        const hash=await computeBlobSha256(data);
        if(exp.image_hash&&/^[a-f0-9]{64}$/i.test(exp.image_hash)&&hash!==exp.image_hash)continue;
        image={id:crypto.randomUUID(),blob:data,sha256:hash,mime_type:data.type,size_bytes:data.size,created_at:new Date().toISOString()};
      }
      const record=image;
      await db.transaction("rw",db.expenses,db.receipt_images,async()=>{
        const current=await db.expenses.get(exp.id);
        if(!current||current.receipt_image_path!==path||current.local_image_id||current.is_deleted)return;
        await db.receipt_images.put(record);
        await db.expenses.update(exp.id,{local_image_id:record.id});
        count++;
      });
    }catch{/* Remote path stays available; retry next sync. */}
  }
  return count;
}

async function performSync(extractOffline:boolean):Promise<SyncResult>{
  const result=emptyResult();
  if(!isSupabaseConfigured()||!navigator.onLine)return {...result,error:"Cloud sync is unavailable or offline."};
  const errors:string[]=[];
  try{
    const supabase=createClient();
    const {data:{user},error}=await supabase.auth.getUser();
    if(error||!user)throw new Error("Sign in before syncing.");
    const owner=user.id;
    if(!syncEnabled(owner))throw new Error("Cloud sync is disabled.");
    await bindSyncDevice(owner);
    if(extractOffline)result.extractedOffline=await processOfflineExtractions(owner);
    try{await pushExpenses(supabase,owner,result,errors);}catch(err){errors.push(message(err));}
    try{await pullExpenses(supabase,owner,result);}catch(err){errors.push(message(err));}
    try{
      await requireActive(owner);
      const meta=await syncMetadata(supabase,owner);
      result.metadataPushed=meta.pushed;result.metadataPulled=meta.pulled;result.metadataConflicts=meta.conflicts;
    }catch(err){errors.push(message(err));}
    try{result.imagesCached=await cacheCloudImages(supabase,owner);}catch(err){errors.push(message(err));}
    result.conflicts=await db.sync_conflicts.filter(c=>c.remote_snapshot.user_id===owner).count();
    if(!errors.length)localStorage.setItem(LAST_SYNCED_KEY+":"+owner,new Date().toISOString());
  }catch(err){errors.push(message(err));}
  if(errors.length)result.error=[...new Set(errors)].slice(0,3).join(" | ");
  return result;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read blob"));
    reader.readAsDataURL(blob);
  });
}
