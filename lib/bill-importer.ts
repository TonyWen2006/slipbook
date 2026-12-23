import type { Currency, StatementTxn } from "@/lib/types/expense";

export interface ParsedBillResult {
  source: "alipay" | "wechat" | "bank_csv";
  rows: Omit<StatementTxn, "id" | "ledger_id" | "account_id" | "import_batch_id" | "created_at">[];
  skippedCount: number;
}

/**
 * Decodes raw CSV bytes automatically handling UTF-8 (with/without BOM) and Alipay GBK.
 */
export function decodeBillBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // UTF-8 BOM
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // If replacement characters appear, decode as GBK (standard for Alipay CSV)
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
 * Parses CSV text from Alipay (16-col GBK), WeChat Pay (11-col UTF-8), or generic bank CSV.
 */
export function parseBillCsv(
  rawText: string,
  defaultCurrency: Currency = "CNY"
): ParsedBillResult {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Locate header row (skipping Alipay/WeChat preamble lines)
  let headerIdx = -1;
  let source: "alipay" | "wechat" | "bank_csv" = "bank_csv";

  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const line = lines[i];
    if (line.includes("交易号") && line.includes("交易对方")) {
      headerIdx = i;
      source = "alipay";
      break;
    }
    if (line.includes("交易单号") && line.includes("交易对方")) {
      headerIdx = i;
      source = "wechat";
      break;
    }
    if (
      /date|日期|时间/i.test(line) &&
      /amount|金额|金額/i.test(line)
    ) {
      headerIdx = i;
      source = "bank_csv";
      break;
    }
  }

  if (headerIdx === -1) {
    return { source: "bank_csv", rows: [], skippedCount: lines.length };
  }

  const headers = splitCsvRow(lines[headerIdx]).map((h) => h.trim());
  const col = (patterns: RegExp[]) =>
    headers.findIndex((h) => patterns.some((p) => p.test(h)));

  const timeIdx = col([/交易时间|付款时间|创建时间|date|日期|时间/i]);
  const merchantIdx = col([/交易对方|商户|merchant|description|details/i]);
  const itemIdx = col([/商品名称|商品|item/i]);
  const amountIdx = col([/金额|金額|amount|withdrawal/i]);
  const dirIdx = col([/收\/支|收支|direction|type/i]);
  const idIdx = col([/交易单号|交易号|order|reference|id/i]);
  const statusIdx = col([/交易状态|当前状态|status/i]);

  const rows: ParsedBillResult["rows"] = [];
  let skippedCount = 0;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = splitCsvRow(lines[i]).map((c) => c.trim());
    if (cells.length < 3) {
      skippedCount++;
      continue;
    }

    const dirRaw = dirIdx >= 0 ? cells[dirIdx] || "" : "";
    const statusRaw = statusIdx >= 0 ? cells[statusIdx] || "" : "";

    // Skip closed/cancelled/neutral rows ("不计收支", "交易关闭")
    if (
      dirRaw.includes("不计收支") ||
      statusRaw.includes("交易关闭") ||
      statusRaw.includes("已关闭")
    ) {
      skippedCount++;
      continue;
    }

    const rawAmt = amountIdx >= 0 ? cells[amountIdx] || "" : "";
    const cleanedNum = Number(rawAmt.replace(/[¥￥$,\sHKDUSD]/gi, ""));
    if (!Number.isFinite(cleanedNum) || cleanedNum === 0) {
      skippedCount++;
      continue;
    }

    const timeRaw = timeIdx >= 0 ? cells[timeIdx] || "" : "";
    const dateMatch = timeRaw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (!dateMatch) {
      skippedCount++;
      continue;
    }
    const isoDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, "0")}-${dateMatch[3].padStart(2, "0")}`;

    const merchant =
      (merchantIdx >= 0 ? cells[merchantIdx] : "") ||
      (itemIdx >= 0 ? cells[itemIdx] : "") ||
      "Unknown";
    const note = itemIdx >= 0 ? cells[itemIdx] || "" : "";

    const direction: "out" | "in" =
      dirRaw.includes("收入") || dirRaw === "in"
        ? "in"
        : dirRaw.includes("支出") || dirRaw === "out"
          ? "out"
          : cleanedNum < 0
            ? "out"
            : "out";

    const externalId =
      (idIdx >= 0 && cells[idIdx] ? cells[idIdx].replace(/\t/g, "") : "") ||
      `${source}:${isoDate}:${Math.abs(cleanedNum).toFixed(2)}:${merchant.slice(0, 16)}`;

    rows.push({
      txn_time: isoDate,
      merchant,
      amount: Math.abs(Number(cleanedNum.toFixed(2))),
      currency:
        source === "alipay" || source === "wechat" ? "CNY" : defaultCurrency,
      direction,
      source,
      external_id: externalId,
      matched_expense_id: null,
      match_score: 0,
      match_status: "unmatched",
      raw_note: note,
    });
  }

  return { source, rows, skippedCount };
}

function splitCsvRow(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}
