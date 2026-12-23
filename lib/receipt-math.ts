import type { ExpenseItem, ReceiptExtractionResult } from "@/lib/types/expense";

export interface ReceiptMathCheck {
  checked: boolean;
  valid: boolean;
  expectedTotal: number;
  actualTotal: number;
  diff: number; // actualTotal - expectedTotal
  messageZh: string;
  messageEn: string;
}

/**
 * Verifies receipt arithmetic integrity:
 * 1) If subtotal is extracted: subtotal - discount + service_charge + tax + tip == total_amount
 * 2) Otherwise, if >= 2 line items exist: sum(items.total_price) - discount + service_charge + tax + tip == total_amount
 * Tolerance: > 0.01 triggers a review warning (e.g. missing tip, service charge, or OCR slip).
 */
export function verifyReceiptMath(
  data: Pick<
    ReceiptExtractionResult,
    "total_amount" | "subtotal" | "discount" | "service_charge" | "tax" | "tip" | "items" | "currency"
  >
): ReceiptMathCheck {
  const actual = Number(data.total_amount || 0);
  const discount = Number(data.discount || 0);
  const service = Number(data.service_charge || 0);
  const tax = Number(data.tax || 0);
  const tip = Number(data.tip || 0);

  let base: number | null = null;
  if (typeof data.subtotal === "number" && data.subtotal > 0) {
    base = data.subtotal;
  } else if (Array.isArray(data.items) && data.items.length >= 2) {
    const itemsSum = data.items.reduce(
      (s: number, it: ExpenseItem) => s + Number(it.total_price || 0),
      0
    );
    if (itemsSum > 0) base = itemsSum;
  }

  if (base === null || actual <= 0) {
    return {
      checked: false,
      valid: true,
      expectedTotal: actual,
      actualTotal: actual,
      diff: 0,
      messageZh: "",
      messageEn: "",
    };
  }

  const expected = Number((base - discount + service + tax + tip).toFixed(2));
  const diff = Number((actual - expected).toFixed(2));
  const absDiff = Math.abs(diff);

  if (absDiff <= 0.01) {
    return {
      checked: true,
      valid: true,
      expectedTotal: expected,
      actualTotal: actual,
      diff: 0,
      messageZh: "小票金额校验一致",
      messageEn: "Receipt totals match",
    };
  }

  const sign = diff > 0 ? "多" : "少";
  const signEn = diff > 0 ? "higher" : "lower";
  const hintZh =
    diff > 0
      ? "可能含服务费/小费或有漏识别项"
      : "可能有未识别折扣或数字识别偏差";
  const hintEn =
    diff > 0
      ? "possibly service charge/tip or a missed line item"
      : "possibly an unparsed discount or OCR digit slip";

  return {
    checked: true,
    valid: false,
    expectedTotal: expected,
    actualTotal: actual,
    diff,
    messageZh: `小票金额校验有差额：实付比明细合计${sign} ${data.currency} ${absDiff.toFixed(2)}（${hintZh}）`,
    messageEn: `Math mismatch: total is ${data.currency} ${absDiff.toFixed(2)} ${signEn} than line items (${hintEn})`,
  };
}
