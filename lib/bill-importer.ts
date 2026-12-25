import { suggestStatementType } from "@/lib/income";
import { CURRENCIES, type Currency, type StatementTxn } from "@/lib/types/expense";

export interface ParsedBillResult {
  source: "alipay" | "wechat" | "bank_csv";
  rows: (Omit<
    StatementTxn,
    "id" | "ledger_id" | "account_id" | "import_batch_id" | "created_at"
  > & { direction_uncertain?: boolean })[];
  skippedCount: number;
  format?: "csv" | "xlsx" | "ofx" | "qif" | "pdf";
  coverage?: { label: string; rows: number; method: "local" | "vision" }[];
  skippedRows?: {row:number;reason:string}[];
}

/**
 * Decodes raw CSV bytes automatically handling UTF-8 (with/without BOM) and Alipay GBK.
 */
export function decodeBillBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (utf8.includes("\uFFFD")) {
    try {
      return new TextDecoder("gbk").decode(bytes);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

/**
 * RFC-4180 compliant CSV parser that properly preserves quoted newlines inside fields
 * (e.g. Alipay/WeChat notes containing embedded line breaks).
 */
export function parseCsvTable(rawText: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (ch === '"') {
      if (inQuotes && rawText[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && rawText[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (inQuotes) throw new Error("Unclosed quoted CSV field.");
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

export function parseNumericCell(raw: string): number {
  let value = raw.normalize("NFKC").trim().replace(/(?:HKD|USD|CNY|EUR|GBP|JPY|HK\$|US\$|[￥¥$€£])/gi, "").trim();
  const negative = /^\(.*\)$/.test(value) || /(?:DR|-)$/i.test(value);
  value = value.replace(/^\((.*)\)$/, "$1").replace(/(?:CR|DR|-)$/i, "").trim();
  if(value.includes(",")&&!/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value))return NaN;
  value=value.replace(/,/g,"");
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(value)) return NaN;
  const number = Number(value);
  return negative ? -Math.abs(number) : number;
}

export type DateOrder = "dmy" | "mdy";
export function normalizeStatementDate(raw: string, order: DateOrder = "dmy"): string | null {
  const value=raw.normalize("NFKC").trim();
  let y: number, m: number, d: number;
  const iso=value.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?:$|[ T])/);
  const local=value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.' ]+(\d{2}|\d{4})(?:$|[ T])/);
  const named=value.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})[ ,-]+(\d{4})(?:$|[ T])/);
  if (iso) [y,m,d]=iso.slice(1).map(Number);
  else if (local) {
    const [a,b,year]=local.slice(1).map(Number); y=year<100?year+(year>=70?1900:2000):year;
    [d,m]=order==="dmy"?[a,b]:[b,a];
  } else if (named) {
    d=Number(named[1]); y=Number(named[3]);
    m=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(named[2].slice(0,3).toLowerCase())+1;
  } else return null;
  if (y<1900 || y>9999 || m<1 || m>12 || d<1 || d>31) return null;
  const date=new Date(Date.UTC(y,m-1,d));
  return date.getUTCFullYear()===y && date.getUTCMonth()===m-1 && date.getUTCDate()===d ? date.toISOString().slice(0,10) : null;
}

export function statementRowKey(row: Pick<StatementTxn,"txn_time"|"merchant"|"amount"|"currency"|"direction">): string {
  return JSON.stringify([row.txn_time,row.merchant.normalize("NFKC").trim().toLowerCase(),row.amount.toFixed(2),row.currency,row.direction]);
}

// Keep identical legitimate rows distinct by occurrence number, while re-importing
// the same statement in the same account remains idempotent.
export function assignFallbackIds(rows: ParsedBillResult["rows"]): ParsedBillResult["rows"] {
  const counts=new Map<string,number>();
  return rows.map(row=>{
    if(row.external_id) return row;
    const key=statementRowKey(row), occurrence=(counts.get(key)??0)+1;
    counts.set(key,occurrence);
    return {...row,external_id:`row:v2:${key}:${occurrence}`};
  });
}

export function filterFreshStatementRows(rows: ParsedBillResult["rows"], existing: Pick<StatementTxn,"account_id"|"external_id"|"source"|"txn_time"|"merchant"|"amount"|"currency"|"direction">[], accountId:string): ParsedBillResult["rows"] {
  const scoped=existing.filter(r=>r.account_id===accountId);
  const seen=new Set(scoped.map(r=>JSON.stringify([r.source,r.external_id])));
  // Match old synthetic IDs by occurrence only, not real provider IDs or all
  // equal-amount transactions. An exact re-import must not create legacy duplicates.
  const legacy=new Map<string,number>();
  for(const row of scoped){
    if(!row.external_id.startsWith(row.source+":")&&!row.external_id.startsWith("pdf-"))continue;
    const key=JSON.stringify([row.source,statementRowKey(row)]);
    legacy.set(key,(legacy.get(key)??0)+1);
  }
  return rows.filter(row=>{
    const key=JSON.stringify([row.source,row.external_id]);
    if(seen.has(key))return false;
    seen.add(key);
    if(row.external_id.startsWith("row:v2:")){
      const lk=JSON.stringify([row.source,statementRowKey(row)]),remaining=legacy.get(lk)??0;
      if(remaining){legacy.set(lk,remaining-1);return false;}
    }
    return true;
  });
}

export function supportedCurrency(value: string): Currency | undefined {
  const key=value.trim().toUpperCase();
  return CURRENCIES.find(c=>c===key);
}

/**
 * Parses CSV text from Alipay (16-col GBK), WeChat Pay (11-col UTF-8), or HK/generic bank CSV.
 * Supports both single signed Amount column AND separate Deposit/Withdrawal columns.
 */
export function parseBillCsv(
  rawText: string,
  defaultCurrency: Currency = "CNY",
  dateOrder: DateOrder = "dmy"
): ParsedBillResult {
  const tables = [",","\t",";"].map(delimiter => { try { return parseCsvTable(rawText, delimiter); } catch { return []; } });
  const table = tables.sort((a,b) => Math.max(0,...b.slice(0,30).map(r=>r.length))-Math.max(0,...a.slice(0,30).map(r=>r.length)))[0];
  if (!table.length && rawText.trim()) throw new Error("Unable to parse delimited statement.");
  return parseBillTable(table, defaultCurrency, dateOrder);
}

export function parseBillTable(table: string[][], defaultCurrency: Currency, dateOrder: DateOrder = "dmy"): ParsedBillResult {

  let headerIdx = -1;
  let source: "alipay" | "wechat" | "bank_csv" = "bank_csv";

  for (let i = 0; i < Math.min(table.length, 30); i++) {
    const joined = table[i].join(",");
    if (joined.includes("交易号") && joined.includes("交易对方")) {
      headerIdx = i;
      source = "alipay";
      break;
    }
    if (joined.includes("交易单号") && joined.includes("交易对方")) {
      headerIdx = i;
      source = "wechat";
      break;
    }
    if (
      /date|日期|时间|時間/i.test(joined) &&
      /amount|金额|金額|withdrawal|deposit|debit|credit|存入|支出/i.test(joined)
    ) {
      headerIdx = i;
      source = "bank_csv";
      break;
    }
  }

  if (headerIdx === -1) {
    return { source: "bank_csv", rows: [], skippedCount: table.length };
  }

  const headers = table[headerIdx].map((h) => h.trim());
  const col = (patterns: RegExp[]) =>
    headers.findIndex((h) => patterns.some((p) => p.test(h)));

  const timeIdx = col([/交易时间|付款时间|创建时间|date|日期|时间|時間/i]);
  const merchantIdx = col([/交易对方|商户|商戶|merchant|description|details|摘要/i]);
  const itemIdx = col([/商品名称|商品|item|remark|备注/i]);
  const amountIdx = col([/金额|金額|amount/i]);
  const depositIdx = col([/deposit|credit|存入|贷方|收入金额/i]);
  const withdrawalIdx = col([/withdrawal|debit|支取|借方|支出金额/i]);
  const dirIdx = col([/收\/支|收支|direction|type/i]);
  const idIdx = col([/交易单号|交易号|order|reference|\bid\b/i]);
  const currencyIdx = col([/^(currency|ccy|币种|幣種|货币|貨幣)$/i]);
  const statusIdx = col([/交易状态|当前状态|status/i]);

  const rows: ParsedBillResult["rows"] = [];
  let skippedCount = 0;
  const skippedRows:NonNullable<ParsedBillResult["skippedRows"]>=[];
  const skip=(row:number,reason:string)=>{skippedCount++;if(skippedRows.length<100)skippedRows.push({row,reason});};

  for (let i = headerIdx + 1; i < table.length; i++) {
    const cells = table[i].map((c) => c.trim());
    if (cells.length < 3) {
      skip(i+1,"Incomplete row");
      continue;
    }

    const dirRaw = dirIdx >= 0 ? cells[dirIdx] || "" : "";
    const statusRaw = statusIdx >= 0 ? cells[statusIdx] || "" : "";

    if (
      dirRaw.includes("不计收支") ||
      statusRaw.includes("交易关闭") ||
      statusRaw.includes("已关闭")
    ) {
      skip(i+1,"Non-transaction or closed transaction");
      continue;
    }

    // Determine amount and direction (handling separate Deposit/Withdrawal columns first)
    let cleanedNum = NaN;
    let inferredDir: "out" | "in" | null = null;

    if (depositIdx >= 0 || withdrawalIdx >= 0) {
      const depVal = depositIdx >= 0 ? parseNumericCell(cells[depositIdx] || "") : NaN;
      const witVal = withdrawalIdx >= 0 ? parseNumericCell(cells[withdrawalIdx] || "") : NaN;
      if (Number.isFinite(depVal) && depVal !== 0 && Number.isFinite(witVal) && witVal !== 0) { skip(i+1,"Conflicting debit and credit"); continue; }
      if (Number.isFinite(depVal) && depVal > 0) {
        cleanedNum = depVal;
        inferredDir = "in";
      } else if (Number.isFinite(witVal) && witVal !== 0) {
        cleanedNum = Math.abs(witVal);
        inferredDir = "out";
      }
    }

    if (!Number.isFinite(cleanedNum) && amountIdx >= 0) {
      cleanedNum = parseNumericCell(cells[amountIdx] || "");
    }

    if (!Number.isFinite(cleanedNum) || cleanedNum === 0) {
      skip(i+1,"Invalid or zero amount");
      continue;
    }

    const timeRaw = timeIdx >= 0 ? cells[timeIdx] || "" : "";
    const isoDate = normalizeStatementDate(timeRaw, dateOrder);
    if (!isoDate) { skip(i+1,"Invalid date"); continue; }
    const inlineCurrency=(amountIdx>=0?cells[amountIdx]:"")?.match(/\b(HKD|USD|CNY|EUR|GBP|JPY)\b/i)?.[1];
    const rawCurrency=(currencyIdx>=0?cells[currencyIdx]:"")||inlineCurrency||"";
    const currency=rawCurrency?supportedCurrency(rawCurrency):source==="alipay"||source==="wechat"?"CNY":defaultCurrency;
    if (!currency) { skip(i+1,"Unsupported currency"); continue; }

    const merchant =
      (merchantIdx >= 0 ? cells[merchantIdx] : "") ||
      (itemIdx >= 0 ? cells[itemIdx] : "") ||
      "Unknown";
    const note =
      itemIdx >= 0 ? (cells[itemIdx] || "").replace(/\s*\r?\n\s*/g, " ") : "";

    const dirLower = dirRaw.toLowerCase();
    const direction: "out" | "in" =
      inferredDir !== null
        ? inferredDir
        : dirRaw.includes("收入") ||
            dirLower === "in" ||
            dirLower === "credit" ||
            dirLower === "deposit" ||
            /存入|存款|贷方|貸方/.test(dirRaw)
          ? "in"
          : /支出|取出|提款|借方/.test(dirRaw) ||
              dirLower === "out" ||
              dirLower === "debit" ||
              dirLower === "withdrawal"
            ? "out"
            : cleanedNum < 0
              ? "out"
              : "in";

    const externalId = (idIdx >= 0 && cells[idIdx] ? cells[idIdx].replace(/\t/g, "") : "");
    const amountRaw=amountIdx>=0?cells[amountIdx]||"":"";
    const hasExplicitDirection = inferredDir!==null || /^(in|out|credit|debit|deposit|withdrawal)$/i.test(dirRaw) || /收入|支出|存入|取出|存款|提款|贷方|貸方|借方/.test(dirRaw) || cleanedNum<0 || /^\s*\+/.test(amountRaw) || /(?:CR|DR)\s*$/i.test(amountRaw);
    // A bare positive value is not necessarily incoming (e.g. credit-card exports).
    const explicitSign = /^\s*\+/.test(amountRaw)||/CR\s*$/i.test(amountRaw)? "in" : cleanedNum<0||/DR\s*$/i.test(amountRaw)?"out":null;
    const directionUncertain = !hasExplicitDirection || (inferredDir===null&&explicitSign!==null&&explicitSign!==direction);
    rows.push({
      txn_time: isoDate,
      merchant,
      amount: Math.abs(Number(cleanedNum.toFixed(2))),
      currency,
      direction_uncertain: directionUncertain,
      direction,
      suggested_type: suggestStatementType(direction,[merchant,note,dirRaw].join(" ")),
      source,
      external_id: externalId,
      matched_expense_id: null,
      match_score: 0,
      match_status: "unmatched",
      raw_note: note,
    });
  }

  return { source, rows: assignFallbackIds(rows), skippedCount, skippedRows, format: "csv" };
}
