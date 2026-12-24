import { normalizeCategoryId } from "@/lib/income";
import type { Expense, TransactionType } from "@/lib/types/expense";

export const SYNC_SCHEMA_VERSION = 2;

export interface RemoteExpenseRow {
  id: string;
  ledger_id: string;
  user_id: string;
  type: TransactionType;
  account_id: string;
  to_account_id: string | null;
  parent_id: string | null;
  merchant_name: string;
  transaction_date: string;
  total_amount: number;
  currency: string;
  fx_rate: number | null;
  base_amount: number | null;
  base_currency: string | null;
  fx_rate_date: string | null;
  category: string;
  category_id: string;
  subcategory_id: string | null;
  items: Expense["items"];
  notes: string;
  tags: string[];
  receipt_image_path: string | null;
  image_hash: string | null;
  perceptual_hash: string | null;
  match_status: "unmatched" | "matched" | "ignored";
  import_batch_id: string | null;
  is_warranty: boolean;
  warranty_months: number;
  is_recurring: boolean;
  status: "draft" | "confirmed";
  version: number;
  schema_version: number;
  deleted_at: string | null;
  created_at?: string;
  updated_at: string;
}

/**
 * Pure serializer: preserves all v2 ledger fields (type, account_id, parent_id, fx_rate, etc.)
 * so cloud sync never silently turns a refund into an expense.
 */
export function toRemoteExpense(
  exp: Expense,
  userId: string,
  remoteImagePath: string | null
): RemoteExpenseRow {
  return {
    id: exp.id,
    ledger_id: exp.ledger_id || "local-default",
    user_id: userId,
    type: exp.type || "expense",
    account_id: exp.account_id || "acc-octopus",
    to_account_id: exp.to_account_id ?? null,
    parent_id: exp.parent_id ?? null,
    merchant_name: exp.merchant_name,
    transaction_date: exp.transaction_date,
    total_amount: exp.total_amount,
    currency: exp.currency,
    fx_rate: exp.fx_rate ?? null,
    base_amount: exp.base_amount ?? null,
    base_currency: exp.base_currency ?? null,
    fx_rate_date: exp.fx_rate_date ?? null,
    category: exp.category,
    category_id: normalizeCategoryId(exp.type,exp.category,exp.category_id),
    subcategory_id: exp.subcategory_id ?? null,
    items: exp.items,
    notes: exp.notes,
    tags: exp.tags,
    receipt_image_path: remoteImagePath,
    image_hash: exp.image_hash ?? null,
    perceptual_hash: exp.perceptual_hash ?? null,
    match_status: exp.match_status || "unmatched",
    import_batch_id: exp.import_batch_id ?? null,
    is_warranty: Boolean(exp.is_warranty),
    warranty_months: exp.warranty_months ?? 0,
    is_recurring: Boolean(exp.is_recurring),
    status: exp.status === "draft" ? "draft" : "confirmed",
    version: exp.version ?? 1,
    schema_version: SYNC_SCHEMA_VERSION,
    deleted_at: exp.is_deleted ? exp.updated_at || new Date().toISOString() : null,
    updated_at: exp.updated_at,
  };
}

/**
 * Pure deserializer: reconstructs local Expense cleanly while preserving local_image_id.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function fromRemoteExpense(row: any, local?: Expense): Expense {
  const validTypes: TransactionType[] = ["expense", "income", "transfer", "refund"];
  const rawType = String(row.type ?? local?.type ?? "expense") as TransactionType;
  const txType: TransactionType = validTypes.includes(rawType) ? rawType : "expense";

  const cat = (row.category ?? local?.category ?? "other") as Expense["category"];

  return {
    id: String(row.id),
    ledger_id: String(row.ledger_id ?? local?.ledger_id ?? "local-default"),
    user_id: String(row.user_id),
    type: txType,
    account_id: String(row.account_id ?? local?.account_id ?? "acc-octopus"),
    to_account_id: row.to_account_id ?? local?.to_account_id ?? null,
    parent_id: row.parent_id ?? local?.parent_id ?? null,
    merchant_name: String(row.merchant_name ?? ""),
    transaction_date: String(row.transaction_date ?? "").slice(0, 10),
    total_amount: Number(row.total_amount ?? 0),
    currency: (row.currency ?? "HKD") as Expense["currency"],
    fx_rate: row.fx_rate !== null && row.fx_rate !== undefined ? Number(row.fx_rate) : local?.fx_rate,
    base_amount:
      row.base_amount !== null && row.base_amount !== undefined
        ? Number(row.base_amount)
        : local?.base_amount,
    base_currency: row.base_currency ?? undefined,
    fx_rate_date: row.fx_rate_date ?? undefined,
    category: cat,
    category_id: normalizeCategoryId(txType,cat,String(row.category_id ?? local?.category_id ?? `cat-${cat}`)),
    subcategory_id: row.subcategory_id ?? local?.subcategory_id ?? null,
    items: Array.isArray(row.items) ? row.items : [],
    notes: String(row.notes ?? ""),
    tags: Array.isArray(row.tags) ? row.tags : [],
    receipt_image_path: row.receipt_image_path ?? null,
    local_image_id: local?.local_image_id ?? null,
    image_hash: row.image_hash ?? local?.image_hash ?? null,
    perceptual_hash: row.perceptual_hash ?? local?.perceptual_hash ?? null,
    match_status: (row.match_status ?? local?.match_status ?? "unmatched") as Expense["match_status"],
    import_batch_id: row.import_batch_id ?? local?.import_batch_id ?? null,
    is_warranty: Boolean(row.is_warranty ?? local?.is_warranty ?? false),
    warranty_months: Number(row.warranty_months ?? local?.warranty_months ?? 0),
    is_recurring: Boolean(row.is_recurring ?? local?.is_recurring ?? false),
    status: row.status === "draft" ? "draft" : "confirmed",
    sync_status: "synced",
    is_deleted: Boolean(row.deleted_at),
    version: Number(row.version ?? local?.version ?? 1),
    sync_base_version: Number(row.version ?? 1),
    sync_base_updated_at: String(row.updated_at ?? ""),
    created_at: String(row.created_at ?? local?.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

export type SyncMergeDecision =
  | { action: "apply_remote"; reason: string }
  | { action: "delete_local"; reason: string }
  | { action: "keep_local"; reason: string }
  | { action: "conflict"; reason: string };

/**
 * Pure conflict-aware merge decision:
 * - Parses timestamps as numeric UTC milliseconds (immune to `.123Z` vs `.123456+00:00` string skew)
 * - Respects tombstones (`remoteDeleted`) so deletes propagate cleanly across devices
 * - Flags concurrent edits (pending local edit + newer/divergent remote) as `conflict`
 */
export function resolveSyncMerge(
  local: Expense | undefined,
  remote: Expense,
  remoteDeleted: boolean
): SyncMergeDecision {
  if (!local) {
    return remoteDeleted
      ? { action: "keep_local", reason: "Remote tombstone for unseen record" }
      : { action: "apply_remote", reason: "New remote record" };
  }

  // Local soft-delete waiting to push wins unless remote was also edited after delete
  if (local.is_deleted && local.sync_status === "pending") {
    return { action: "keep_local", reason: "Pending local soft-delete" };
  }

  if (remoteDeleted) {
    if (local.sync_status === "pending") {
      return {
        action: "conflict",
        reason: "Remote deleted while local has unsynced edits",
      };
    }
    return {
      action: "delete_local",
      reason: "Remote soft-delete tombstone propagated",
    };
  }

  const localEpoch = Date.parse(local.updated_at || "") || 0;
  const remoteEpoch = Date.parse(remote.updated_at || "") || 0;
  const localVer = local.version ?? 1;
  const remoteVer = remote.version ?? 1;

  // Concurrent modification detection: local has unsynced edits AND remote moved forward
  if (local.sync_status === "pending") {
    const contentDiffers =
      local.merchant_name !== remote.merchant_name ||
      Math.abs(local.total_amount - remote.total_amount) >= 0.01 ||
      local.category !== remote.category ||
      local.transaction_date !== remote.transaction_date;

    if (contentDiffers && (remoteVer >= localVer || remoteEpoch > localEpoch)) {
      return {
        action: "conflict",
        reason: `Concurrent edit (local v${localVer} vs remote v${remoteVer})`,
      };
    }
    return { action: "keep_local", reason: "Local pending edit is newer" };
  }

  // Clean synced local record: apply remote if version is higher or UTC timestamp is strictly newer
  if (remoteVer > localVer || remoteEpoch > localEpoch) {
    return { action: "apply_remote", reason: "Remote is newer" };
  }

  return { action: "keep_local", reason: "Local is already up to date" };
}

/** Existing remote records must never be overwritten without a known matching base. */
export function canPushAgainstRemote(local: Expense, remote: Expense): boolean {
  return local.user_id === remote.user_id &&
    local.sync_base_version !== undefined &&
    local.sync_base_version === remote.version &&
    (!local.sync_base_updated_at || local.sync_base_updated_at === remote.updated_at);
}
