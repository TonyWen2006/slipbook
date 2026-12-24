import { describe, expect, it } from "vitest";
import { parseBillCsv, normalizeStatementDate, parseNumericCell, filterFreshStatementRows, decodeBillBuffer } from "@/lib/bill-importer";
import { parseOfx, parseQif } from "@/lib/statement-formats";
import { aggregatePdfPages, parseSignedPdfTable, pdfRowsFromExtraction } from "@/lib/pdf-statement";
import { ReceiptExtractionSchema } from "@/lib/types/expense";

describe("statement dates and amounts",()=>{
  it("supports HK and US date conventions and rejects impossible dates",()=>{
    expect(normalizeStatementDate("24/12/2026")).toBe("2026-12-24");
    expect(normalizeStatementDate("12/24/2026","mdy")).toBe("2026-12-24");
    expect(normalizeStatementDate("24 Dec 2026")).toBe("2026-12-24");
    expect(normalizeStatementDate("29/02/2025")).toBeNull();
    expect(normalizeStatementDate("2026-02-30")).toBeNull();
    expect(normalizeStatementDate("01/02/2026","mdy")).toBe("2026-01-02");
  });
  it("handles accounting signs and rejects invalid numbers",()=>{
    expect(parseNumericCell("(HKD 1,234.50)")).toBe(-1234.5);
    expect(parseNumericCell("30 DR")).toBe(-30);
    expect(parseNumericCell("30 CR")).toBe(30);
    expect(parseNumericCell("unknown")).toBeNaN();
  });
  it("supports UTF-16 spreadsheets and semicolon separators",()=>{
    const utf16=new Uint8Array([255,254,65,0]);
    expect(decodeBillBuffer(utf16.buffer)).toBe("A");
    const parsed=parseBillCsv("Date;Description;Amount;Currency\n24/12/2026;Cafe;-32;USD","HKD");
    expect(parsed.rows[0]).toMatchObject({txn_time:"2026-12-24",currency:"USD",direction:"out",amount:32,direction_uncertain:false});
  });
  it("reports rejected rows and never assumes unsigned positive means confirmed income",()=>{
    const result=parseBillCsv("Date,Description,Amount\n24/12/2026,Unknown,50\n31/02/2026,Invalid,10\n25/12/2026,Shop,-12","HKD");
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].direction_uncertain).toBe(true);
    expect(result.rows[1].direction_uncertain).toBe(false);
    expect(result.skippedRows).toEqual([{row:3,reason:"Invalid date"}]);
  });
  it("preserves repeated equal rows, avoids same-file re-import and scopes IDs by account",()=>{
    const rows=parseBillCsv("Date,Description,Amount\n24/12/2026,Bus,-5\n24/12/2026,Bus,-5","HKD").rows;
    expect(rows[0].external_id).not.toBe(rows[1].external_id);
    const existing=rows.map(r=>({...r,account_id:"bank"}));
    expect(filterFreshStatementRows(rows,existing,"bank")).toHaveLength(0);
    expect(filterFreshStatementRows(rows,existing,"octopus")).toHaveLength(2);
    expect(filterFreshStatementRows(rows,[{...existing[0],external_id:"bank_csv:2026-12-24:5.00:Bus"}],"bank")).toHaveLength(1);
  });
});

describe("local statement formats",()=>{
  it("parses signed OFX rows and retains provider ID and currency",()=>{
    const raw="<OFX><BANKTRANLIST><CURDEF>HKD<STMTTRN><DTPOSTED>20261224000000<TRNAMT>-45.50<FITID>TEST1<NAME>Cafe</STMTTRN></BANKTRANLIST></OFX>";
    expect(parseOfx(raw,"USD").rows[0]).toMatchObject({currency:"HKD",amount:45.5,external_id:"ofx:TEST1",direction:"out",txn_time:"2026-12-24"});
    expect(()=>parseOfx(raw+raw,"HKD")).toThrow("one OFX account");
  });
  it("parses QIF salary and explicit internal transfer",()=>{
    const qif="!Type:Bank\nD24/12/2026\nT100\nPSalary\n^\nD25/12/2026\nT-20\nPOctopus\nL[Octopus]\n^\n";
    expect(parseQif(qif,"HKD","dmy").rows.map(r=>r.suggested_type)).toEqual(["income","transfer"]);
  });
});

describe("complete PDF statement coverage",()=>{
  it("uses local text only if every data line is signed and valid",()=>{
    const header=["Date","Description","Amount"];
    expect(parseSignedPdfTable([header,["24/12/2026","Cafe","-20"]],"HKD","dmy")?.[0].amount).toBe(20);
    expect(parseSignedPdfTable([header,["24/12/2026","Cafe","20"]],"HKD","dmy")).toBeNull();
    expect(parseSignedPdfTable([header,["24/12/2026","Cafe","-20"],["Unreadable"]],"HKD","dmy")).toBeNull();
  });
  it("rejects incomplete page coverage and invalid OCR dates; preserves incoming direction",()=>{
    const page={label:"Page 1",rows:[],method:"vision" as const};
    expect(()=>aggregatePdfPages([page],2)).toThrow("coverage incomplete");
    expect(aggregatePdfPages([page,{...page,label:"Page 2"}],2).coverage).toHaveLength(2);
    const base=ReceiptExtractionSchema.parse({merchant_name:"Octopus",date:"2026-12-24",total_amount:100,type:"transfer",statement_direction:"in"});
    expect(pdfRowsFromExtraction([base],2)[0]).toMatchObject({direction:"in",suggested_type:"transfer",direction_uncertain:false});
    expect(pdfRowsFromExtraction([{...base,type:"expense"}],2)[0]).toMatchObject({direction:"in",suggested_type:"income",direction_uncertain:true});
    expect(()=>pdfRowsFromExtraction([{...base,uncertain_fields:["date"]}],2)).toThrow("uncertain date");
  });
});
