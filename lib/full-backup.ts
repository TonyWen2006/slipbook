"use client";

import JSZip from "jszip";
import Dexie from "dexie";
import { z } from "zod";
import { db, ensureSeedData, type LocalReceiptImage } from "@/lib/db/dexie";
import { downloadBlob } from "@/lib/export-utils";
import { decryptBackupZip, encryptBackupZip, isEncryptedBackup } from "@/lib/backup-crypto";
import { validateMeta, localMetaKey, type MetaKind } from "@/lib/db/meta-model";
import { getReceiptSignedUrl } from "@/lib/supabase/expenses";
import { CURRENCIES, EXPENSE_CATEGORIES, type Account, type BudgetRecord, type CategoryRecord, type DigestReport, type Expense, type MonthlyClosure, type RuleRecord, type StatementTxn } from "@/lib/types/expense";

export const FULL_BACKUP_SCHEMA_VERSION = 3;
const MAX_ZIP_ENTRIES = 5000;
const MAX_BYTES = 250 * 1024 * 1024;
const MAX_JSON = 32 * 1024 * 1024;
const MAX_MANIFEST = 4 * 1024 * 1024;
const MAX_IMAGE = 25 * 1024 * 1024;
const MAX_THUMB = 4 * 1024 * 1024;
const KINDS = ["accounts","categories","rules","budgets","statement_txns","monthly_closures","reports"] as const satisfies readonly MetaKind[];

export interface BackupImageEntry {
  id:string; sha256:string; mime_type:string; file:string; thumbnail_file?:string; thumbnail_sha256?:string; created_at:string;
}
export interface FullBackupManifest {
  app:"Slipbook"; schema_version:number; hash_algo:"sha256"; exported_at:string; data_sha256:string; owner_id?:string;
  counts:{expenses:number; images:number; accounts:number; categories:number; rules:number; budgets:number; statement_txns:number; monthly_closures:number; reports?:number};
  images:BackupImageEntry[];
}
export interface FullBackupDataPayload {
  expenses:Expense[]; accounts:Account[]; categories:CategoryRecord[]; rules:RuleRecord[]; budgets:BudgetRecord[];
  statement_txns:StatementTxn[]; monthly_closures:MonthlyClosure[]; reports?:DigestReport[];
  settings:{primaryCurrency?:string|null;lang?:string|null};
}
export interface InspectedArchive {
  manifest:FullBackupManifest; data:FullBackupDataPayload; zip:JSZip; checksumValid:boolean; invalidRowsSkipped:number;
  source?:"zip"|"encrypted"|"legacy-json"; missingImageReferences?:number;
}
export interface RestoreSummary {
  mode:"merge"|"replace"; expensesRestored:number; existingSkipped:number; imagesRestored:number;
  imagesDeduplicated:number; accountsRestored:number; rulesRestored:number; invalidRowsSkipped:number; preferencesWarning?:boolean;
}
const id=z.string().min(1).max(250), finite=z.number().finite(), currency=z.enum(CURRENCIES), date=z.iso.date();
const optId=id.nullable().optional(), optText=z.string().optional();
const item=z.object({name:z.string(),quantity:finite.positive(),unit_price:finite.nonnegative(),total_price:finite.nonnegative()});
const BackupExpenseSchema=z.object({
  id,user_id:id.default("local"),ledger_id:id.default("local-default").refine(v=>v!=="sandbox"),
  type:z.enum(["expense","income","transfer","refund"]).default("expense"),account_id:id.optional(),to_account_id:optId,parent_id:optId,
  merchant_name:z.string(),transaction_date:date,total_amount:finite.nonnegative(),currency,
  // Offline rates deliberately record their provenance as "offline", not a fabricated date.
  fx_rate:finite.positive().optional(),base_amount:finite.nonnegative().optional(),base_currency:currency.optional(),fx_rate_date:date.or(z.literal("offline")).optional(),
  category:z.enum(EXPENSE_CATEGORIES),category_id:id.optional(),subcategory_id:optId,items:z.array(item).default([]),notes:z.string().default(""),tags:z.array(z.string()).default([]),
  receipt_image_path:z.string().nullable().default(null),local_image_id:optId,image_hash:z.string().nullable().optional(),perceptual_hash:z.string().nullable().optional(),
  match_status:z.enum(["unmatched","matched","ignored"]).optional(),import_batch_id:optId,is_warranty:z.boolean().optional(),
  warranty_months:z.number().int().min(0).max(120).optional(),is_recurring:z.boolean().optional(),status:z.enum(["draft","confirmed"]).default("confirmed"),
  sync_status:z.enum(["local_only","pending","synced","pending_extract"]).default("local_only"),is_deleted:z.boolean().optional(),version:z.number().int().positive().optional(),
  created_at:optText,updated_at:optText,
}).superRefine((r,ctx)=>{
  if(r.status==="confirmed"&&!r.is_deleted&&r.type==="transfer"&&(!r.account_id||!r.to_account_id||r.account_id===r.to_account_id))ctx.addIssue({code:"custom",message:"Confirmed transfer needs distinct accounts"});
});
const BackupDataSchema=z.object({
  expenses:z.array(z.unknown()).default([]),accounts:z.array(z.unknown()).default([]),categories:z.array(z.unknown()).default([]),
  rules:z.array(z.unknown()).default([]),budgets:z.array(z.unknown()).default([]),statement_txns:z.array(z.unknown()).default([]),
  monthly_closures:z.array(z.unknown()).default([]),reports:z.array(z.unknown()).default([]),
  settings:z.object({primaryCurrency:currency.nullable().optional(),lang:z.enum(["zh","en"]).nullable().optional()}).default({}),
});
const sha=z.string().regex(/^[a-f0-9]{64}$/i);
const path=z.string().regex(/^(images|thumbnails)\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/i);
const count=z.number().int().nonnegative();
const manifestSchema=z.object({
  app:z.literal("Slipbook"),schema_version:z.number().int().min(1).max(FULL_BACKUP_SCHEMA_VERSION),hash_algo:z.literal("sha256"),
  exported_at:z.string(),data_sha256:sha,owner_id:id.optional(),
  counts:z.object({expenses:count,images:count,accounts:count,categories:count,rules:count,budgets:count,statement_txns:count,monthly_closures:count,reports:count.optional()}),
  images:z.array(z.object({id,sha256:sha,mime_type:z.enum(["image/jpeg","image/png","image/webp"]),file:path,thumbnail_file:path.optional(),thumbnail_sha256:sha.optional(),created_at:z.string()})).max(MAX_ZIP_ENTRIES),
});

export async function sha256Text(text:string):Promise<string>{
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
export async function sha256Blob(blob:Blob):Promise<string>{
  const digest=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
export function sanitizeBackupPayload(raw:unknown):{data:FullBackupDataPayload;invalidRowsSkipped:number}{
  const top=BackupDataSchema.safeParse(raw);
  if(!top.success)throw new Error("Backup data.json does not match Slipbook schema.");
  let invalidRowsSkipped=0;
  const expenses:Expense[]=[];
  const seen=new Set<string>();
  for(const row of top.data.expenses){
    const parsed=BackupExpenseSchema.safeParse(row);
    if(!parsed.success||seen.has(parsed.data.id)){invalidRowsSkipped++;continue;}
    const r=parsed.data;seen.add(r.id);
    expenses.push({...r,created_at:r.created_at??"",updated_at:r.updated_at??r.created_at??""});
  }
  const data:FullBackupDataPayload={expenses,accounts:[],categories:[],rules:[],budgets:[],statement_txns:[],monthly_closures:[],reports:[],settings:top.data.settings};
  for(const kind of KINDS){
    const keys=new Set<string>(), rows:Record<string,unknown>[]=[];
    for(const row of top.data[kind]){
      try{
        if(!row||typeof row!=="object"||Array.isArray(row))throw new Error("Invalid metadata");
        const value=row as Record<string,unknown>, key=String(kind==="monthly_closures"?value.month??"":value.id??"");
        if(!key||keys.has(key))throw new Error("Duplicate metadata ID");
        const checked=validateMeta(kind,key,value);if(!checked)throw new Error("Invalid metadata");
        keys.add(key);rows.push(checked);
      }catch{invalidRowsSkipped++;}
    }
    Object.assign(data,{[kind]:rows});
  }
  return {data,invalidRowsSkipped};
}
export async function buildBackupManifest(data:FullBackupDataPayload,images:BackupImageEntry[],ownerId?:string):Promise<{dataJson:string;manifest:FullBackupManifest}>{
  const dataJson=JSON.stringify({...data,reports:data.reports??[]});
  const manifest:FullBackupManifest={app:"Slipbook",schema_version:FULL_BACKUP_SCHEMA_VERSION,hash_algo:"sha256",exported_at:new Date().toISOString(),
    data_sha256:await sha256Text(dataJson),owner_id:ownerId,counts:{expenses:data.expenses.length,images:images.length,accounts:data.accounts.length,categories:data.categories.length,rules:data.rules.length,budgets:data.budgets.length,statement_txns:data.statement_txns.length,monthly_closures:data.monthly_closures.length,reports:data.reports?.length??0},images};
  return {dataJson,manifest};
}
function enforceArchiveSize(zip:JSZip){
  const entries=Object.values(zip.files);
  if(entries.length>MAX_ZIP_ENTRIES)throw new Error("Archive has too many files.");
  let total=0;
  for(const entry of entries){
    if(entry.dir)continue;
    if(entry.unsafeOriginalName&&entry.unsafeOriginalName!==entry.name)throw new Error("Unsafe archive path.");
    const size=(entry as unknown as {_data?:{uncompressedSize?:number}})._data?.uncompressedSize;
    if(!Number.isSafeInteger(size)||size!<0)throw new Error("Invalid archive entry length.");
    total+=size!;if(total>MAX_BYTES)throw new Error("Archive exceeds 250 MB uncompressed limit.");
  }
}
// Bound actual decoded bytes as well as ZIP central-directory sizes.
async function readEntry(zip:JSZip,name:string,limit:number):Promise<Blob>{
  const entry=zip.file(name);if(!entry)throw new Error("Missing backup file: "+name);
  const stream=(entry as unknown as {internalStream(type:"uint8array"):JSZip.JSZipStreamHelper<Uint8Array>}).internalStream("uint8array");
  return new Promise((resolve,reject)=>{
    let total=0;const chunks:ArrayBuffer[]=[];
    stream.on("data",value=>{
      total+=value.byteLength;
      if(total>limit){stream.pause();reject(new Error("Backup file exceeds size limit: "+name));return;}
      chunks.push(new Uint8Array(value).buffer);
    }).on("error",reject).on("end",()=>resolve(new Blob(chunks))).resume();
  });
}
function validateManifestPaths(manifest:FullBackupManifest){
  const ids=new Set<string>(),paths=new Set<string>();
  for(const image of manifest.images){
    if(ids.has(image.id)||paths.has(image.file)||!image.file.startsWith("images/"))throw new Error("Duplicate or invalid backup image.");
    ids.add(image.id);paths.add(image.file);
    if(image.thumbnail_file){
      if(paths.has(image.thumbnail_file)||!image.thumbnail_file.startsWith("thumbnails/")||(manifest.schema_version>=3&&!image.thumbnail_sha256))throw new Error("Invalid backup thumbnail entry.");
      paths.add(image.thumbnail_file);
    }
  }
  if(manifest.counts.images!==manifest.images.length)throw new Error("Backup image count mismatch.");
}
async function verifyImages(manifest:FullBackupManifest,zip:JSZip,stage=false){
  const rows:LocalReceiptImage[]=[];
  let total=0;
  for(const entry of manifest.images){
    const raw=await readEntry(zip,entry.file,MAX_IMAGE);
    total+=raw.size;
    if(total>MAX_BYTES)throw new Error("Extracted images exceed size limit.");
    if(await sha256Blob(raw)!==entry.sha256.toLowerCase())throw new Error("Image checksum mismatch: "+entry.file);
    const blob=new Blob([raw],{type:entry.mime_type});
    let thumbnail_blob:Blob|undefined;
    if(entry.thumbnail_file){
      const thumb=await readEntry(zip,entry.thumbnail_file,MAX_THUMB);total+=thumb.size;
      if(total>MAX_BYTES)throw new Error("Extracted images exceed size limit.");
      if(entry.thumbnail_sha256&&await sha256Blob(thumb)!==entry.thumbnail_sha256.toLowerCase())throw new Error("Thumbnail checksum mismatch: "+entry.thumbnail_file);
      // Legacy thumbnails were not authenticated; don't restore them.
      if(entry.thumbnail_sha256)thumbnail_blob=new Blob([thumb],{type:"image/webp"});
    }
    if(stage)rows.push({id:entry.id,blob,thumbnail_blob,mime_type:entry.mime_type,sha256:entry.sha256.toLowerCase(),size_bytes:blob.size+(thumbnail_blob?.size??0),created_at:entry.created_at});
  }
  return rows;
}
function missingReferences(data:FullBackupDataPayload,manifest:FullBackupManifest){
  const images=new Map(manifest.images.map(i=>[i.id,i.sha256.toLowerCase()]));
  return data.expenses.filter(e=>!e.is_deleted&&(e.local_image_id
    ? !images.has(e.local_image_id)||(manifest.schema_version>=3&&e.image_hash!==images.get(e.local_image_id))
    : Boolean(e.receipt_image_path)||e.sync_status==="pending_extract")).length;
}
function checkOwner(data:FullBackupDataPayload,manifest:FullBackupManifest,owner:string){
  if((manifest.owner_id&&manifest.owner_id!==owner&&manifest.owner_id!=="local")||data.expenses.some(e=>e.user_id!=="local"&&e.user_id!==owner))throw new Error("Sign in to the original account before restoring this archive.");
}
function isReal(row:{ledger_id?:string}){return row.ledger_id!=="sandbox";}

export async function exportFullArchiveZip(userId="local",password?:string):Promise<FullBackupManifest>{
  // Snapshot only this owner's real ledger and referenced image blobs in one read transaction.
  const {data,images}=await db.transaction("r",[db.sync_state,db.expenses,db.accounts,db.categories,db.rules,db.budgets,db.statement_txns,db.monthly_closures,db.reports,db.receipt_images],async()=>{
    const bound=await db.sync_state.get("device-owner");
    if(bound&&bound.value!==userId)throw new Error("Sign in to the original cloud account before exporting.");
    const foreign=await db.expenses.filter(e=>isReal(e)&&e.user_id!=="local"&&e.user_id!==userId).count();
    if(foreign)throw new Error("Other account records exist in this browser. Export blocked.");
    const expenses=await db.expenses.filter(e=>isReal(e)&&(e.user_id==="local"||e.user_id===userId)).toArray();
    const ids=[...new Set(expenses.filter(e=>!e.is_deleted).map(e=>e.local_image_id).filter((v):v is string=>Boolean(v)))];
    const imageRows=await db.receipt_images.bulkGet(ids);
    const data:FullBackupDataPayload={expenses,accounts:await db.accounts.filter(isReal).toArray(),categories:await db.categories.filter(isReal).toArray(),
      rules:await db.rules.toArray(),budgets:await db.budgets.toArray(),statement_txns:await db.statement_txns.filter(isReal).toArray(),monthly_closures:await db.monthly_closures.toArray(),reports:await db.reports.toArray(),
      settings:{primaryCurrency:localStorage.getItem("rt_primary_currency_v2"),lang:localStorage.getItem("receipt_tracker_lang")}};
    return {data,images:imageRows.filter((x):x is LocalReceiptImage=>Boolean(x))};
  });
  const zip=new JSZip(),entries:BackupImageEntry[]=[];
  const imageById=new Map(images.map(i=>[i.id,i]));
  const byHash=new Map<string,string>(), byPath=new Map<string,string>();
  let total=0;
  for(const exp of data.expenses){
    // Keep unsynced deletions, but never archive obsolete receipt data for tombstones.
    if(exp.is_deleted){exp.local_image_id=null;exp.receipt_image_path=null;continue;}
    const image=exp.local_image_id?imageById.get(exp.local_image_id):undefined;
    if(!image&&!exp.local_image_id&&!exp.receipt_image_path&&exp.sync_status!=="pending_extract")continue;
    if(!image&&exp.receipt_image_path&&byPath.has(exp.receipt_image_path)){
      const cached=entries.find(i=>i.id===byPath.get(exp.receipt_image_path!))!;
      if(exp.image_hash&&/^[a-f0-9]{64}$/i.test(exp.image_hash)&&exp.image_hash.toLowerCase()!==cached.sha256)throw new Error("Receipt image checksum mismatch. Backup stopped.");
      exp.local_image_id=cached.id;exp.image_hash=cached.sha256;continue;
    }
    let blob=image?.blob;
    if(!blob&&exp.receipt_image_path&&userId!=="local"&&exp.receipt_image_path.startsWith(userId+"/")){
      const url=await getReceiptSignedUrl(exp.receipt_image_path);
      if(url){const res=await fetch(url,{signal:AbortSignal.timeout(30_000)});if(res.ok)blob=await res.blob();}
    }
    if(!blob)throw new Error("Receipt image unavailable. Sync/download missing receipts before creating a complete backup.");
    if(blob.size>MAX_IMAGE)throw new Error("Receipt image exceeds the 25 MB archive limit.");
    const hash=await sha256Blob(blob);
    if(exp.image_hash&&/^[a-f0-9]{64}$/i.test(exp.image_hash)&&hash!==exp.image_hash.toLowerCase())throw new Error("Receipt image checksum mismatch. Backup stopped.");
    let imageId=byHash.get(hash);
    if(!imageId){
      const mime=blob.type||image?.mime_type||"image/webp";
      if(!["image/jpeg","image/png","image/webp"].includes(mime))throw new Error("Unsupported receipt image type: "+mime);
      imageId=crypto.randomUUID();const ext=mime==="image/jpeg"?"jpg":mime==="image/png"?"png":"webp";
      const file="images/"+imageId+"."+ext;total+=blob.size;
      zip.file(file,await blob.arrayBuffer());
      const entry:BackupImageEntry={id:imageId,sha256:hash,mime_type:mime,file,created_at:image?.created_at??exp.created_at};
      if(image?.thumbnail_blob){
        if(image.thumbnail_blob.size>MAX_THUMB)throw new Error("Thumbnail exceeds archive limit.");
        entry.thumbnail_file="thumbnails/"+imageId+".webp";entry.thumbnail_sha256=await sha256Blob(image.thumbnail_blob);
        total+=image.thumbnail_blob.size;zip.file(entry.thumbnail_file,await image.thumbnail_blob.arrayBuffer());
      }
      if(total>MAX_BYTES)throw new Error("Backup exceeds 250 MB limit.");
      entries.push(entry);byHash.set(hash,imageId);
    }
    exp.local_image_id=imageId;exp.image_hash=hash;
    if(exp.receipt_image_path)byPath.set(exp.receipt_image_path,imageId);
  }
  const checked=sanitizeBackupPayload(data);
  if(checked.invalidRowsSkipped)throw new Error("Local data contains invalid rows. Backup stopped rather than omitting them.");
  const {dataJson,manifest}=await buildBackupManifest(checked.data,entries,userId);
  const manifestJson=JSON.stringify(manifest);
  const encoder=new TextEncoder();
  const dataSize=encoder.encode(dataJson).length,manifestSize=encoder.encode(manifestJson).length;
  if(dataSize>MAX_JSON||manifestSize>MAX_MANIFEST||total+dataSize+manifestSize>MAX_BYTES||entries.length*2+4>MAX_ZIP_ENTRIES)throw new Error("Backup exceeds archive limits.");
  zip.file("data.json",dataJson);zip.file("manifest.json",manifestJson);
  const zipBlob=await zip.generateAsync({type:"blob",compression:"STORE"});
  if(zipBlob.size>MAX_BYTES)throw new Error("Backup file exceeds 250 MB limit.");
  const output=password?await encryptBackupZip(zipBlob,password):zipBlob;
  downloadBlob(output,"slipbook-full-backup-"+new Date().toISOString().slice(0,10)+(password?".slipbook":".zip"));
  return manifest;
}

export async function inspectBackupFile(file:File,password?:string):Promise<InspectedArchive>{
  if(file.size>MAX_BYTES)throw new Error("Backup file exceeds 250 MB limit.");
  const encrypted=await isEncryptedBackup(file);
  if(!encrypted&&file.name.toLowerCase().endsWith(".json")){
    if(file.size>MAX_JSON)throw new Error("Legacy JSON exceeds size limit.");
    const parsed=JSON.parse(await file.text());if(!Array.isArray(parsed))throw new Error("Invalid legacy JSON backup.");
    const {data,invalidRowsSkipped}=sanitizeBackupPayload({expenses:parsed});
    const {manifest}=await buildBackupManifest(data,[]);
    return {manifest,data,zip:new JSZip(),checksumValid:true,invalidRowsSkipped,source:"legacy-json",missingImageReferences:missingReferences(data,manifest)};
  }
  const blob=encrypted?await decryptBackupZip(file,password):file;
  const zip=await JSZip.loadAsync(await blob.arrayBuffer());
  enforceArchiveSize(zip);
  const manifest=manifestSchema.parse(JSON.parse(await (await readEntry(zip,"manifest.json",MAX_MANIFEST)).text()));
  validateManifestPaths(manifest);
  const dataJson=await (await readEntry(zip,"data.json",MAX_JSON)).text();
  const checksumValid=await sha256Text(dataJson)===manifest.data_sha256.toLowerCase();
  if(!checksumValid)throw new Error("Backup checksum mismatch; nothing was restored.");
  const raw=JSON.parse(dataJson);
  const {data,invalidRowsSkipped}=sanitizeBackupPayload(raw);
  // Counts are checked against the original arrays; legacy invalid rows are reported separately.
  for(const kind of ["expenses",...KINDS] as const){
    const actual=Array.isArray(raw[kind])?raw[kind].length:0;
    if((manifest.counts[kind]??0)!==actual)throw new Error("Backup count mismatch: "+kind);
  }
  const missingImageReferences=missingReferences(data,manifest);
  if(manifest.schema_version>=3&&(["expenses",...KINDS].some(kind=>!Array.isArray(raw[kind]))||!raw.settings||invalidRowsSkipped||missingImageReferences))throw new Error("Incomplete or invalid v3 backup; nothing restored.");
  await verifyImages(manifest,zip);
  return {manifest,data,zip,checksumValid,invalidRowsSkipped,source:encrypted?"encrypted":"zip",missingImageReferences};
}

/** Merge fills missing IDs only (including metadata); never resurrect a known local tombstone or overwrite a divergent record. */
export function shouldInsertOnMerge(existing:unknown,knownDeletion=false){return !existing&&!knownDeletion;}
export async function restoreFullArchive(archive:InspectedArchive,mode:"merge"|"replace",cloudSyncEnabled=false,ownerId="local"):Promise<RestoreSummary>{
  const run=()=>restoreImpl(archive,mode,cloudSyncEnabled,ownerId);
  // Serialize with other tabs' cloud sync; callers pause syncing before entering.
  if(typeof navigator!=="undefined"&&navigator.locks)return Promise.resolve(navigator.locks.request("slipbook-cloud-sync",run));
  return run();
}
async function restoreImpl(archive:InspectedArchive,mode:"merge"|"replace",cloudSyncEnabled:boolean,ownerId:string):Promise<RestoreSummary>{
  const {manifest,data,zip,invalidRowsSkipped}=archive;
  if(!archive.checksumValid)throw new Error("Backup checksum mismatch; nothing was restored.");
  if(mode==="replace"&&(invalidRowsSkipped||manifest.schema_version<3||archive.source==="legacy-json"||archive.missingImageReferences))throw new Error("Replace requires a complete checksummed ZIP with no invalid rows or missing receipts.");
  checkOwner(data,manifest,ownerId);
  // All attachment verification finishes before any database write.
  const staged=await verifyImages(manifest,zip,true);
  const imageMap=new Map(staged.map(i=>[i.id,i]));
  const tables=[db.expenses,db.receipt_images,db.accounts,db.categories,db.rules,db.budgets,db.statement_txns,db.monthly_closures,db.reports,db.sync_conflicts,db.extraction_cache,db.sync_queue];
  const summary:RestoreSummary={mode,expensesRestored:0,existingSkipped:0,imagesRestored:0,imagesDeduplicated:0,accountsRestored:0,rulesRestored:0,invalidRowsSkipped};
  await db.transaction("rw",[...tables,db.sync_meta_base,db.sync_meta_conflicts,db.sync_state],async()=>{
    const foreign=await db.expenses.filter(e=>e.user_id!=="local"&&e.user_id!==ownerId).count();
    const bound=await db.sync_state.get("device-owner");
    if(foreign||(bound&&bound.value!==ownerId))throw new Error("Restore requires the original account in this browser.");
    if(mode==="replace"){
      if(await db.sync_conflicts.count()||await db.sync_meta_conflicts.count())throw new Error("Resolve existing sync conflicts before replacing local data.");
      await Promise.all(tables.map(t=>t.clear()));
      await db.sync_meta_base.clear();await db.sync_meta_conflicts.clear();
    }
    await db.sync_state.filter(r=>r.key.startsWith("expense-cursor:")).delete();
    const remapped=new Map<string,string>();
    for(const exp of data.expenses){
      if(mode==="merge"&&!shouldInsertOnMerge(await db.expenses.get(exp.id))){summary.existingSkipped++;continue;}
      const image=exp.local_image_id?imageMap.get(exp.local_image_id):undefined;
      let localImageId:string|null=null;
      if(image){
        localImageId=remapped.get(image.id)??null;
        if(!localImageId){
          const candidate=await db.receipt_images.where("sha256").equals(image.sha256).first();
          const duplicate=candidate&&candidate.blob.size===image.blob.size&&await Dexie.waitFor(sha256Blob(candidate.blob))===image.sha256?candidate:undefined;
          if(duplicate){localImageId=duplicate.id;summary.imagesDeduplicated++;}
          else{localImageId=await db.receipt_images.get(image.id)?crypto.randomUUID():image.id;await db.receipt_images.put({...image,id:localImageId});summary.imagesRestored++;}
          remapped.set(image.id,localImageId);
        }
      }
      const remotePath=ownerId!=="local"&&exp.receipt_image_path?.startsWith(ownerId+"/")?exp.receipt_image_path:null;
      const pendingExtract=exp.sync_status==="pending_extract";
      // Legacy missing images cannot become false evidence or unusable extraction jobs.
      const syncStatus=pendingExtract&&localImageId?"pending_extract":cloudSyncEnabled||exp.is_deleted?"pending":"local_only";
      await db.expenses.put({...exp,local_image_id:localImageId,receipt_image_path:localImageId?null:remotePath,image_hash:image?.sha256??(remotePath?exp.image_hash:null),
        status:pendingExtract&&!localImageId?"draft":exp.status,sync_status:syncStatus,sync_base_version:undefined,sync_base_updated_at:undefined});
      if(syncStatus==="pending_extract")await db.sync_queue.add({entity_type:"offline_receipt",entity_id:exp.id,action:"extract_and_save",created_at:new Date().toISOString(),retries:0});
      summary.expensesRestored++;
    }
    for(const kind of KINDS){
      const table=db.table<Record<string,unknown>,string>(kind);
      for(const record of data[kind]??[]){
        const value=record as unknown as Record<string,unknown>,key=String(kind==="monthly_closures"?value.month:value.id);
        if(mode==="merge"){
          const existing=await table.get(key);
          const base=await db.sync_meta_base.get(localMetaKey(ownerId,kind,key));
          if(!shouldInsertOnMerge(existing,Boolean(base))){summary.existingSkipped++;continue;}
        }
        await table.put(value);
        if(kind==="accounts")summary.accountsRestored++;if(kind==="rules")summary.rulesRestored++;
      }
    }
    // Seed only on legacy/merge recovery; v3 replacement preserves its recorded metadata.
    if(mode==="merge")await ensureSeedData();
  });
  if(typeof window!=="undefined")try{
    // Merge preserves the current device preferences; replace applies only validated preferences.
    if(mode==="replace"){
      if(data.settings.primaryCurrency)localStorage.setItem("rt_primary_currency_v2",data.settings.primaryCurrency);
      if(data.settings.lang)localStorage.setItem("receipt_tracker_lang",data.settings.lang);
      window.dispatchEvent(new Event("rt-settings-changed"));
    }
    localStorage.removeItem("rt_last_synced_at_v4:"+ownerId);
  }catch{summary.preferencesWarning=true;}
  return summary;
}
