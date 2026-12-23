"use client";

import { downloadBlob } from "@/lib/export-utils";
import { CATEGORY_COLORS, formatMoney, type ExpenseCategory } from "@/lib/types/expense";

export interface ShareCardData {
  monthLabel: string;
  currency: string;
  totalSpent: number;
  receiptCount: number;
  topCategories: Array<{ key: ExpenseCategory; label: string; amount: number; pct: number }>;
  insightText?: string;
}

/**
 * Renders a 1080×1350 editorial Monthly Spending Share Card (PNG) on Canvas
 * suitable for Xiaohongshu / WeChat Moments.
 */
export async function downloadMonthlyShareCard(data: ShareCardData): Promise<void> {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Clean editorial off-white background
  ctx.fillStyle = "#fafafa";
  ctx.fillRect(0, 0, 1080, 1350);

  // Top dark accent bar
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, 1080, 14);

  // Brand header
  ctx.fillStyle = "#0a0a0a";
  ctx.font = "700 34px system-ui, -apple-system, sans-serif";
  ctx.fillText("SLIPBOOK", 80, 100);

  ctx.fillStyle = "#71717a";
  ctx.font = "500 28px system-ui, -apple-system, sans-serif";
  ctx.fillText(data.monthLabel, 80, 146);

  // Hero card
  ctx.fillStyle = "#ffffff";
  roundRect(ctx, 72, 195, 936, 260, 28);
  ctx.fill();
  ctx.strokeStyle = "#e4e4e7";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#71717a";
  ctx.font = "500 28px system-ui, -apple-system, sans-serif";
  ctx.fillText("NET MONTHLY SPEND", 120, 265);

  ctx.fillStyle = "#0a0a0a";
  ctx.font = "800 84px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText(formatMoney(data.totalSpent, data.currency), 120, 365);

  ctx.fillStyle = "#52525b";
  ctx.font = "500 26px system-ui, -apple-system, sans-serif";
  ctx.fillText(`${data.receiptCount} transactions logged`, 120, 420);

  // Top Categories Bars
  ctx.fillStyle = "#0a0a0a";
  ctx.font = "700 32px system-ui, -apple-system, sans-serif";
  ctx.fillText("Top Categories", 80, 535);

  let y = 590;
  for (const cat of data.topCategories.slice(0, 5)) {
    ctx.fillStyle = "#18181b";
    ctx.font = "600 28px system-ui, -apple-system, sans-serif";
    ctx.fillText(cat.label, 80, y);

    ctx.fillStyle = "#52525b";
    ctx.font = "600 26px ui-monospace, monospace";
    const rightText = `${formatMoney(cat.amount, data.currency)} (${cat.pct}%)`;
    const w = ctx.measureText(rightText).width;
    ctx.fillText(rightText, 1000 - w, y);

    // Track
    ctx.fillStyle = "#e4e4e7";
    roundRect(ctx, 80, y + 18, 920, 22, 11);
    ctx.fill();

    // Fill
    ctx.fillStyle = CATEGORY_COLORS[cat.key] || "#0a0a0a";
    roundRect(ctx, 80, y + 18, Math.max(24, (920 * cat.pct) / 100), 22, 11);
    ctx.fill();

    y += 96;
  }

  // Optional summary quote box
  if (data.insightText) {
    ctx.fillStyle = "#18181b";
    roundRect(ctx, 72, 1075, 936, 175, 24);
    ctx.fill();

    ctx.fillStyle = "#a1a1aa";
    ctx.font = "600 22px system-ui, -apple-system, sans-serif";
    ctx.fillText("SUMMARY", 110, 1122);

    ctx.fillStyle = "#fafafa";
    ctx.font = "400 26px system-ui, -apple-system, sans-serif";
    wrapText(ctx, data.insightText, 110, 1165, 860, 36, 2);
  }

  // Footer
  ctx.fillStyle = "#a1a1aa";
  ctx.font = "500 22px system-ui, -apple-system, sans-serif";
  const host =
    typeof window !== "undefined" ? window.location.host : "slipbook.app";
  ctx.fillText(`Slipbook · Local-First Ledger · ${host}`, 80, 1305);

  canvas.toBlob((blob) => {
    if (blob) {
      downloadBlob(blob, `slipbook-${data.monthLabel}.png`);
    }
  }, "image/png");
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number
) {
  let line = "";
  let lineCount = 0;
  for (const ch of text) {
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line.length > 0) {
      ctx.fillText(line, x, y + lineCount * lineHeight);
      line = ch;
      lineCount++;
      if (lineCount >= maxLines) return;
    } else {
      line = test;
    }
  }
  if (line && lineCount < maxLines) {
    ctx.fillText(line, x, y + lineCount * lineHeight);
  }
}
