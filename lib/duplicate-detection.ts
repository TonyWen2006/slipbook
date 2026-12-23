"use client";

import { db } from "@/lib/db/dexie";
import { hammingDistanceHex } from "@/lib/perceptual-hash";
import type { Expense } from "@/lib/types/expense";

/**
 * Computes a hex SHA-256 hash of a Blob using Web Crypto API for exact image dedup.
 */
export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  reason: "image_hash" | "perceptual_hash" | "merchant_date_amount" | null;
  matchedExpense: Expense | null;
}

/**
 * Checks local Dexie DB for an exact SHA-256 or perceptual dHash (hamming <= 6) match.
 */
export async function findDuplicateByImageHash(
  sha256: string,
  perceptualHash?: string
): Promise<DuplicateCheckResult> {
  if (sha256) {
    const match = await db.expenses
      .where("image_hash")
      .equals(sha256)
      .filter((e) => !e.is_deleted)
      .first();

    if (match) {
      return {
        isDuplicate: true,
        reason: "image_hash",
        matchedExpense: match,
      };
    }
  }

  if (perceptualHash) {
    const recent = await db.expenses
      .orderBy("transaction_date")
      .reverse()
      .filter((e) => !e.is_deleted && Boolean(e.perceptual_hash))
      .limit(300)
      .toArray();

    const pMatch = recent.find(
      (e) =>
        e.perceptual_hash &&
        hammingDistanceHex(perceptualHash, e.perceptual_hash) <= 6
    );
    if (pMatch) {
      return {
        isDuplicate: true,
        reason: "perceptual_hash",
        matchedExpense: pMatch,
      };
    }
  }

  return { isDuplicate: false, reason: null, matchedExpense: null };
}

/**
 * Checks local Dexie DB for a duplicate transaction by merchant + date + amount.
 */
export async function findDuplicateByFields(params: {
  merchant_name: string;
  transaction_date: string;
  total_amount: number;
}): Promise<DuplicateCheckResult> {
  const normMerchant = normalizeMerchant(params.merchant_name);
  if (!normMerchant || !params.transaction_date || params.total_amount <= 0) {
    return { isDuplicate: false, reason: null, matchedExpense: null };
  }

  const sameDay = await db.expenses
    .where("transaction_date")
    .equals(params.transaction_date)
    .filter((e) => !e.is_deleted)
    .toArray();

  const match = sameDay.find((e) => {
    const amountClose = Math.abs(e.total_amount - params.total_amount) < 0.015;
    const merchantSame =
      normalizeMerchant(e.merchant_name) === normMerchant ||
      normalizeMerchant(e.merchant_name).includes(normMerchant) ||
      normMerchant.includes(normalizeMerchant(e.merchant_name));
    return amountClose && merchantSame;
  });

  if (match) {
    return {
      isDuplicate: true,
      reason: "merchant_date_amount",
      matchedExpense: match,
    };
  }

  return { isDuplicate: false, reason: null, matchedExpense: null };
}

function normalizeMerchant(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}
