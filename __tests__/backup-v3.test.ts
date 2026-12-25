import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { buildBackupManifest, inspectBackupFile, restoreFullArchive, sanitizeBackupPayload, sha256Blob, shouldInsertOnMerge, type FullBackupDataPayload } from "@/lib/full-backup";
import { BackupPasswordRequired, decryptBackupZip, encryptBackupZip, isEncryptedBackup } from "@/lib/backup-crypto";

const data:FullBackupDataPayload={expenses:[{id:"test-a",user_id:"local",ledger_id:"local-default",type:"income",merchant_name:"Synthetic",transaction_date:"2026-12-24",total_amount:50,currency:"HKD",category:"other",items:[],notes:"",tags:[],receipt_image_path:null,status:"confirmed",sync_status:"local_only",created_at:"",updated_at:""}],accounts:[],categories:[],rules:[],budgets:[],statement_txns:[],monthly_closures:[],reports:[{id:"report",period_type:"weekly",period_label:"7d",summary_json:"{}",insight_text:"Synthetic",created_at:""}],settings:{primaryCurrency:"HKD",lang:"zh"}};

async function fixture(options:{alterData?:boolean;alterImage?:boolean;alterThumbnail?:boolean;countMismatch?:boolean;legacy?:boolean;missingRef?:boolean}={}){
  const original=new Blob(["synthetic image"]),thumb=new Blob(["synthetic thumbnail"]);
  const imageHash=await sha256Blob(original);
  const d={...data,expenses:[{...data.expenses[0],local_image_id:options.missingRef?"missing":"img",image_hash:imageHash}]};
  const {manifest,dataJson}=await buildBackupManifest(d,[{id:"img",sha256:imageHash,mime_type:"image/webp",file:"images/img.webp",thumbnail_file:"thumbnails/img.webp",thumbnail_sha256:await sha256Blob(thumb),created_at:""}],"local");
  if(options.countMismatch)manifest.counts.expenses++;
  if(options.legacy){manifest.schema_version=2;delete manifest.images[0].thumbnail_sha256;}
  const zip=new JSZip();zip.file("manifest.json",JSON.stringify(manifest));zip.file("data.json",options.alterData?dataJson+" ":dataJson);
  zip.file("images/img.webp",options.alterImage?"bad":await original.arrayBuffer());zip.file("thumbnails/img.webp",options.alterThumbnail?"bad":await thumb.arrayBuffer());
  return new File([await zip.generateAsync({type:"arraybuffer"})],"synthetic.zip",{type:"application/zip"});
}
describe("Backup v3 integrity and recovery preflight",()=>{
  it("round-trips data, income, reports, original and thumbnail hashes",async()=>{
    const result=await inspectBackupFile(await fixture());
    expect(result.manifest.schema_version).toBe(3);
    expect(result.data.expenses[0]).toMatchObject({type:"income",total_amount:50,local_image_id:"img"});
    expect(result.data.reports).toEqual(data.reports);
    expect(result.missingImageReferences).toBe(0);
  });
  it.each([{alterData:true},{alterImage:true},{alterThumbnail:true},{countMismatch:true},{missingRef:true}])("blocks corrupted or incomplete archives: %o",async flags=>{
    await expect(inspectBackupFile(await fixture(flags))).rejects.toThrow();
  });
  it("reads legacy ZIP archives but blocks destructive replace",async()=>{
    const result=await inspectBackupFile(await fixture({legacy:true}));
    expect(result.manifest.schema_version).toBe(2);
    await expect(restoreFullArchive(result,"replace")).rejects.toThrow("Replace requires");
  });
  it("reads legacy JSON without claiming an original checksum and disallows replace",async()=>{
    const result=await inspectBackupFile(new File([JSON.stringify(data.expenses)],"old.json"));
    expect(result.source).toBe("legacy-json");
    await expect(restoreFullArchive(result,"replace")).rejects.toThrow("Replace requires");
  });
  it("rejects invalid currencies, impossible dates, duplicate IDs and malformed metadata",()=>{
    const result=sanitizeBackupPayload({...data,expenses:[data.expenses[0],data.expenses[0],{...data.expenses[0],id:"bad-currency",currency:"ZZZ"},{...data.expenses[0],id:"bad-date",transaction_date:"2026-02-31"}],accounts:[{id:"bad"}]});
    expect(result.data.expenses).toHaveLength(1);
    expect(result.invalidRowsSkipped).toBe(4);
  });
  it("never overwrites existing data or known metadata tombstones in merge",()=>{
    expect(shouldInsertOnMerge(undefined)).toBe(true);
    expect(shouldInsertOnMerge({id:"existing"})).toBe(false);
    expect(shouldInsertOnMerge(undefined,true)).toBe(false);
  });
  it("rejects foreign owner before database access",async()=>{
    const result=await inspectBackupFile(await fixture());
    result.manifest.owner_id="different-account";
    await expect(restoreFullArchive(result,"merge",false,"local")).rejects.toThrow("original account");
  });
});
describe("Encrypted backup envelope",()=>{
  const password="synthetic-password-123";
  it("round-trips an actual ZIP, detects password requirement, rejects wrong password and tampering",async()=>{
    const zip=await fixture();
    const encrypted=await encryptBackupZip(zip,password);
    expect(await isEncryptedBackup(encrypted)).toBe(true);
    const file=new File([encrypted],"encrypted.slipbook");
    await expect(inspectBackupFile(file)).rejects.toBeInstanceOf(BackupPasswordRequired);
    const inspected=await inspectBackupFile(file,password);
    expect(inspected.source).toBe("encrypted");
    expect(inspected.data.reports).toEqual(data.reports);
    await expect(decryptBackupZip(encrypted,"incorrect-password")).rejects.toThrow("Incorrect backup password");
    const bytes=new Uint8Array(await encrypted.arrayBuffer());bytes[bytes.length-1]^=1;
    await expect(decryptBackupZip(new Blob([bytes]),password)).rejects.toThrow("damaged encrypted file");
  });
  it("does not reuse encryption salt or nonce",async()=>{
    const blob=new Blob(["synthetic"]);
    const a=await encryptBackupZip(blob,password),b=await encryptBackupZip(blob,password);
    expect(Array.from(new Uint8Array(await a.arrayBuffer()))).not.toEqual(Array.from(new Uint8Array(await b.arrayBuffer())));
    await expect(encryptBackupZip(blob,"short")).rejects.toThrow("12-256");
  });
});
