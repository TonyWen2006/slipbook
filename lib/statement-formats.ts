import { assignFallbackIds, decodeBillBuffer, normalizeStatementDate, parseBillCsv, parseBillTable, parseNumericCell, supportedCurrency, type DateOrder, type ParsedBillResult } from "@/lib/bill-importer";
import { suggestStatementType } from "@/lib/income";
import type { Currency } from "@/lib/types/expense";

function makeRow(date: string, merchant: string, amount: number, currency: Currency, id="", note=""): ParsedBillResult["rows"][number] {
  const direction=amount<0?"out":"in";
  return {txn_time:date,merchant:merchant||"Unknown",amount:Math.abs(amount),currency,direction,suggested_type:suggestStatementType(direction,merchant+" "+note),source:"bank_csv",external_id:id,match_status:"unmatched",raw_note:note};
}

const field=(text:string,key:string)=>text.match(new RegExp(`<${key}>([^<\\r\\n]*)`,"i"))?.[1]?.trim()??"";
export function parseOfx(raw:string, fallback:Currency):ParsedBillResult {
  // Accept both XML OFX and legacy SGML OFX; reject investment / multi-account files.
  if(!/<(?:BANKTRANLIST|CCSTMTRS)>/i.test(raw)||/<INVTRANLIST>/i.test(raw))throw new Error("Unsupported OFX statement type.");
  const lists=raw.match(/<BANKTRANLIST>/gi)??[];
  if(lists.length!==1)throw new Error("Import one OFX account per file.");
  const currencyRaw=field(raw,"CURDEF");
  const currency=currencyRaw?supportedCurrency(currencyRaw):fallback;
  if(!currency)throw new Error("Unsupported statement currency.");
  const blocks=[...raw.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi)];
  const rows:ParsedBillResult["rows"]=[];let skippedCount=0;
  for(const [,block] of blocks){
    const stamp=field(block,"DTPOSTED").match(/^(\d{4})(\d{2})(\d{2})/);
    const date=stamp?normalizeStatementDate(stamp.slice(1).join("-")):null;
    const amount=parseNumericCell(field(block,"TRNAMT"));
    if(!date||!Number.isFinite(amount)||amount===0){skippedCount++;continue;}
    const id=field(block,"FITID");const note=field(block,"MEMO");
    rows.push(makeRow(date,field(block,"NAME")||note,amount,currency,id?"ofx:"+id:"",note));
  }
  if(!blocks.length)throw new Error("No OFX transactions found.");
  return {source:"bank_csv",format:"ofx",rows:assignFallbackIds(rows),skippedCount};
}

export function parseQif(raw:string,currency:Currency,order:DateOrder):ParsedBillResult {
  if (!/^!Type:(Bank|Cash|CCard)\s*$/im.test(raw) || /^!Type:(Invst|Oth)/im.test(raw) || (raw.match(/^!Type:/gim)??[]).length!==1) throw new Error("Import one bank, cash or credit-card QIF account per file.");
  const rows:ParsedBillResult["rows"]=[];let skippedCount=0;
  for(const block of raw.split(/^\^\s*$/m)){
    const lines=block.split(/\r?\n/).filter(Boolean);
    const get=(key:string)=>lines.find(s=>s.startsWith(key))?.slice(1).trim()??"";
    if(!lines.some(s=>/^[DT]/.test(s)))continue;
    const date=normalizeStatementDate(get("D").replace(/\s*'\s*/,"/"),order);
    const amount=parseNumericCell(get("T"));
    if(!date||!Number.isFinite(amount)||amount===0){skippedCount++;continue;}
    const row=makeRow(date,get("P")||get("M"),amount,currency,"",get("M"));
    if(/^\[.+\]$/.test(get("L")))row.suggested_type="transfer";
    rows.push(row);
  }
  return {source:"bank_csv",format:"qif",rows:assignFallbackIds(rows),skippedCount};
}

function parseXml(text:string):Document {
  if(text.length>15_000_000 || /<!DOCTYPE|<!ENTITY/i.test(text))throw new Error("Unsupported or oversized workbook XML.");
  const doc=new DOMParser().parseFromString(text,"application/xml");
  if(doc.getElementsByTagName("parsererror").length)throw new Error("Invalid workbook XML.");
  return doc;
}
const elements=(root:Document|Element, name:string)=>Array.from(root.getElementsByTagNameNS("*",name));
const cellText=(el:Element,name:string)=>elements(el,name)[0]?.textContent??"";
function excelDate(value:string,date1904:boolean):string {
  if(!/^\d+(?:\.\d+)?$/.test(value))return value;
  const serial=Math.floor(Number(value));
  if(serial<1||serial>2958465||(!date1904&&serial===60))return value;
  const base=Date.UTC(date1904?1904:1899,date1904?0:11,date1904?1:31);
  return new Date(base+(serial-(date1904?0:serial>60?1:0))*86400000).toISOString().slice(0,10);
}
export async function parseXlsx(buffer:ArrayBuffer,currency:Currency,order:DateOrder):Promise<ParsedBillResult>{
  const JSZip=(await import("jszip")).default;
  const zip=await JSZip.loadAsync(buffer);
  const read=async(path:string)=>{const file=zip.file(path);if(!file)throw new Error("Workbook is missing "+path);return parseXml(await file.async("string"));};
  const workbook=await read("xl/workbook.xml");
  const rels=await read("xl/_rels/workbook.xml.rels");
  const shared=zip.file("xl/sharedStrings.xml")?elements(await read("xl/sharedStrings.xml"),"si").map(si=>elements(si,"t").map(t=>t.textContent??"").join("")):[];
  const sheets=elements(workbook,"sheet");
  if(sheets.length!==1)throw new Error("For safety, export one account worksheet per XLSX file.");
  const date1904=["1","true"].includes(elements(workbook,"workbookPr")[0]?.getAttribute("date1904")??"");
  const id=sheets[0].getAttribute("r:id")??sheets[0].getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id");
  const target=elements(rels,"Relationship").find(r=>r.getAttribute("Id")===id)?.getAttribute("Target");
  if(!target||!/^\/?(?:xl\/)?worksheets\/[\w.-]+\.xml$/.test(target))throw new Error("Unsupported worksheet relationship.");
  const data=await read(target.startsWith("/")?target.slice(1):target.startsWith("xl/")?target:"xl/"+target);
  const table:string[][]=[];
  let dateColumn=-1;
  for(const row of elements(data,"row")){
    const cells:string[]=[];
    for(const c of elements(row,"c")){
      const ref=c.getAttribute("r")?.match(/^([A-Z]+)\d+$/);if(!ref)continue;
      const col=[...ref[1]].reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1;
      if(col>255)throw new Error("Workbook has too many columns.");
      const type=c.getAttribute("t"),value=cellText(c,"v");
      if(elements(c,"f").length)throw new Error("Export workbook formulas to values or CSV before importing.");
      cells[col]=type==="s"?shared[Number(value)]??"":type==="inlineStr"?elements(c,"t").map(t=>t.textContent??"").join(""):value;
    }
    if(dateColumn<0)dateColumn=cells.findIndex(c=>/date|日期|时间|時間/i.test(c??""));
    else if(cells[dateColumn])cells[dateColumn]=excelDate(cells[dateColumn],date1904);
    table.push(Array.from(cells,c=>c??""));
    if(table.length>50000)throw new Error("Workbook has too many rows; split it first.");
  }
  return {...parseBillTable(table,currency,order),format:"xlsx"};
}

export async function parseStatementFile(file:File,currency:Currency,order:DateOrder):Promise<ParsedBillResult>{
  if(file.size>20*1024*1024)throw new Error("Statement exceeds 20 MB; split it first.");
  const bytes=await file.arrayBuffer();
  if(/\.xlsx$/i.test(file.name))return parseXlsx(bytes,currency,order);
  const raw=decodeBillBuffer(bytes);
  if(/\.(ofx|qfx)$/i.test(file.name)||/<OFX>/i.test(raw))return parseOfx(raw,currency);
  if(/\.qif$/i.test(file.name)||/^!Type:/im.test(raw))return parseQif(raw,currency,order);
  if(!/\.(csv|tsv|txt)$/i.test(file.name))throw new Error("Unsupported file. Use CSV, TSV, XLSX, OFX/QFX, QIF or PDF.");
  return parseBillCsv(raw,currency,order);
}
