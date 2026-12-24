import { suggestStatementType } from "@/lib/income";
import type { Currency, StatementTxn } from "@/lib/types/expense";

export interface ParsedBillResult {
  source: "alipay" | "wechat" | "bank_csv";
  rows: (Omit<
    StatementTxn,
    "id" | "ledger_id" | "account_id" | "import_batch_id" | "created_at"
  > & { direction_uncertain?: boolean })[];
  skippedCount: number;
}

/**
 * Decodes raw CSV bytes automatically handling UTF-8 (with/without BOM) and Alipay GBK.
 */
export function decodeBillBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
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
export function parseCsvTable(rawText: string): string[][] {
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
    } else if (ch === "," && !inQuotes) {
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
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

function parseNumericCell(raw: string): number {
  const cleaned = raw.replace(/[¥￥$,\sHKDUSDCNYEURGBP]/gi, "");
  if (!cleaned) return NaN;
  return Number(cleaned);
}

/**
 * Parses CSV text from Alipay (16-col GBK), WeChat Pay (11-col UTF-8), or HK/generic bank CSV.
 * Supports both single signed Amount column AND separate Deposit/Withdrawal columns.
 */
export function parseBillCsv(
  rawText: string,
  defaultCurrency: Currency = "CNY"
): ParsedBillResult {
  const table = parseCsvTable(rawText);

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
      /date|日期|时间/i.test(joined) &&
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

  const timeIdx = col([/交易时间|付款时间|创建时间|date|日期|时间/i]);
  const merchantIdx = col([/交易对方|商户|merchant|description|details|摘要/i]);
  const itemIdx = col([/商品名称|商品|item|remark|备注/i]);
  const amountIdx = col([/金额|金額|amount/i]);
  const depositIdx = col([/deposit|credit|存入|贷方|收入金额/i]);
  const withdrawalIdx = col([/withdrawal|debit|支取|借方|支出金额/i]);
  const dirIdx = col([/收\/支|收支|direction|type/i]);
  const idIdx = col([/交易单号|交易号|order|reference|id/i]);
  const statusIdx = col([/交易状态|当前状态|status/i]);

  const rows: ParsedBillResult["rows"] = [];
  let skippedCount = 0;

  for (let i = headerIdx + 1; i < table.length; i++) {
    const cells = table[i].map((c) => c.trim());
    if (cells.length < 3) {
      skippedCount++;
      continue;
    }

    const dirRaw = dirIdx >= 0 ? cells[dirIdx] || "" : "";
    const statusRaw = statusIdx >= 0 ? cells[statusIdx] || "" : "";

    if (
      dirRaw.includes("不计收支") ||
      statusRaw.includes("交易关闭") ||
      statusRaw.includes("已关闭")
    ) {
      skippedCount++;
      continue;
    }

    // Determine amount and direction (handling separate Deposit/Withdrawal columns first)
    let cleanedNum = NaN;
    let inferredDir: "out" | "in" | null = null;

    if (depositIdx >= 0 || withdrawalIdx >= 0) {
      const depVal = depositIdx >= 0 ? parseNumericCell(cells[depositIdx] || "") : NaN;
      const witVal = withdrawalIdx >= 0 ? parseNumericCell(cells[withdrawalIdx] || "") : NaN;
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
            dirRaw.includes("存入")
          ? "in"
          : dirRaw.includes("支出") ||
              dirLower === "out" ||
              dirLower === "debit" ||
              dirLower === "withdrawal"
            ? "out"
            : cleanedNum < 0
              ? "out"
              : "in";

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
      suggested_type: suggestStatementType(direction,[merchant,note,dirRaw].join(" ")),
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
