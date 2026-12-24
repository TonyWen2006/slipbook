"use client";

import { assignFallbackIds, normalizeStatementDate, parseNumericCell, type DateOrder, type ParsedBillResult } from "@/lib/bill-importer";
import { fetchAiEndpoint } from "@/lib/api-client";
import { compressReceiptImage } from "@/lib/image-compression";
import { extractedType, suggestStatementType } from "@/lib/income";
import type { Currency, ReceiptExtractionResult } from "@/lib/types/expense";

type PageResult={rows:ParsedBillResult["rows"];label:string;method:"local"|"vision"};

/** Only accept locally parsed pages when every line is a well-formed signed transaction.
 * Arbitrary PDF text layouts must fall back to vision instead of guessing columns. */
export function parseSignedPdfTable(lines:string[][],currency:Currency,order:DateOrder):ParsedBillResult["rows"]|null{
  if(lines.length<2 || lines[0].length!==3 || !/^(date|transaction date|日期|交易日期)$/i.test(lines[0][0]) || !/^(description|merchant|details|摘要|商户|商戶)$/i.test(lines[0][1]) || !/^(amount|金额|金額)$/i.test(lines[0][2]))return null;
  const rows:ParsedBillResult["rows"]=[];
  for(const line of lines.slice(1)){
    if(line.length!==3||!line[1].trim()||!/^\s*[+-]|\s*(?:CR|DR)\s*$|^\s*\(/i.test(line[2]))return null;
    const date=normalizeStatementDate(line[0],order),amount=parseNumericCell(line[2]);
    if(!date||!Number.isFinite(amount)||amount===0)return null;
    const direction=amount>0?"in":"out";
    rows.push({txn_time:date,merchant:line[1],amount:Math.abs(amount),direction,currency,source:"bank_csv",suggested_type:suggestStatementType(direction,line[1]),external_id:"",match_status:"unmatched"});
  }
  return rows;
}

export function pdfRowsFromExtraction(items:ReceiptExtractionResult[],page:number):ParsedBillResult["rows"]{
  return items.map((item,i)=>{
    const date=normalizeStatementDate(item.date);
    if(!date||item.uncertain_fields.includes("date")||!Number.isFinite(item.total_amount)||item.total_amount<=0||item.uncertain_fields.includes("total_amount")||!item.merchant_name.trim())throw new Error(`Page ${page}, row ${i+1}: uncertain date, amount or description. Import a clearer statement or CSV instead.`);
    const known=item.statement_direction==="in"||item.statement_direction==="out";
    const type=extractedType(item);
    const direction=known?item.statement_direction as "in"|"out":type==="income"||type==="refund"?"in":"out";
    const conflict=type!=="transfer"&&(direction==="in"?type==="expense":type!=="expense");
    const suggested=conflict?suggestStatementType(direction,item.merchant_name):type;
    return {txn_time:date,merchant:item.merchant_name,amount:item.total_amount,currency:item.currency,direction,direction_uncertain:!known||conflict||item.uncertain_fields.includes("statement_direction"),suggested_type:suggested,source:"bank_csv",external_id:"",match_status:"unmatched",raw_note:`PDF page ${page}, row ${i+1}`};
  });
}

export function aggregatePdfPages(pages:PageResult[],expected:number):ParsedBillResult{
  if(pages.length!==expected)throw new Error("PDF coverage incomplete; no rows imported.");
  return {source:"bank_csv",format:"pdf",rows:assignFallbackIds(pages.flatMap(p=>p.rows)),skippedCount:0,coverage:pages.map(p=>({label:p.label,rows:p.rows.length,method:p.method}))};
}

export async function importPdfStatement(file:File,currency:Currency,order:DateOrder,onProgress:(done:number,total:number)=>void):Promise<ParsedBillResult>{
  if(file.size>20*1024*1024)throw new Error("PDF exceeds 20 MB; split it first.");
  const pdfjs=await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc="/pdf.worker.min.mjs";
  const task=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer())});
  const pdf=await task.promise;
  try{
    // Explicit capacity limit, never silently truncate a file.
    if(pdf.numPages>20)throw new Error("PDF has more than 20 pages. Split into smaller files before importing.");
    const pages:PageResult[]=[];
    for(let p=1;p<=pdf.numPages;p++){
      onProgress(p-1,pdf.numPages);
      const page=await pdf.getPage(p);
      try{
        const content=await page.getTextContent();
        const table=new Map<number,{x:number;text:string}[]>();
        for(const item of content.items){
          if(!("str" in item)||!item.str.trim())continue;
          const y=Math.round(item.transform[5]/2)*2;
          const line=table.get(y)??[];line.push({x:item.transform[4],text:item.str.trim()});table.set(y,line);
        }
        const lines=[...table.entries()].sort((a,b)=>b[0]-a[0]).map(([,line])=>line.sort((a,b)=>a.x-b.x).map(x=>x.text));
        const local=parseSignedPdfTable(lines,currency,order);
        if(local){pages.push({rows:local,label:`Page ${p}`,method:"local"});continue;}
        const base=page.getViewport({scale:1});
        const viewport=page.getViewport({scale:Math.min(2.5,1600/Math.max(1,base.width),2400/Math.max(1,base.height))});
        const canvas=document.createElement("canvas");canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
        try{
          const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Canvas unavailable.");
          ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
          await page.render({canvasContext:ctx,canvas,viewport}).promise;
          const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("Page encoding failed.")),"image/webp",0.90));
          const compressed=await compressReceiptImage(new File([blob],`page-${p}.webp`,{type:"image/webp"}),{maxWidth:1600,maxHeight:2400,quality:0.86});
          const response=await fetchAiEndpoint("/api/receipts/extract",{imageBase64:compressed.dataUrl,statementPage:true});
          const json=await response.json();
          if(!response.ok||!json.success||!Array.isArray(json.data?.expenses))throw new Error(`Page ${p}: ${json.error??"Extraction failed."} No partial import was made.`);
          const rows=pdfRowsFromExtraction(json.data.expenses,p);
          if(!rows.length&&!json.data.noTransactions)throw new Error(`Page ${p}: no confirmed result.`);
          pages.push({rows,label:`Page ${p}`,method:"vision"});
        }finally{canvas.width=0;canvas.height=0;}
      }finally{page.cleanup();}
    }
    onProgress(pdf.numPages,pdf.numPages);
    return aggregatePdfPages(pages,pdf.numPages);
  }finally{await task.destroy();}
}
