import { createClient } from "./client";
import type { Expense, ExpenseInput } from "@/lib/types/expense";

export interface ExpenseFilters {
  search?: string;
  category?: string;
  startDate?: string;
  endDate?: string;
}

const RECEIPT_BUCKET = "receipts";

export async function listExpenses(filters?: ExpenseFilters): Promise<Expense[]> {
  const supabase = createClient();
  let query = supabase
    .from("expenses")
    .select("*")
    .order("transaction_date", { ascending: false })
    .order("created_at", { ascending: false });

  if (filters?.category && filters.category !== "all") {
    query = query.eq("category", filters.category);
  }
  if (filters?.startDate) {
    query = query.gte("transaction_date", filters.startDate);
  }
  if (filters?.endDate) {
    query = query.lte("transaction_date", filters.endDate);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  let rows = (data ?? []).map(normalizeExpenseRow);

  // Client-side substring match across merchant_name, notes, and tags
  const keyword = filters?.search?.trim().toLowerCase();
  if (keyword) {
    rows = rows.filter(
      (r) =>
        r.merchant_name.toLowerCase().includes(keyword) ||
        r.notes.toLowerCase().includes(keyword) ||
        r.tags.some((t) => t.toLowerCase().includes(keyword)) ||
        r.items.some((item) => item.name.toLowerCase().includes(keyword))
    );
  }

  return rows;
}

export async function createExpenseWithReceipt(
  input: Omit<ExpenseInput, "receipt_image_path">,
  imageBlob?: Blob | null
): Promise<Expense> {
  const supabase = createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new Error("Please sign in to save expenses.");
  }

  const expenseId = crypto.randomUUID();
  let receiptPath: string | null = null;

  if (imageBlob) {
    const yearMonth = (input.transaction_date || new Date().toISOString().slice(0, 10)).slice(
      0,
      7
    );
    const ext = imageBlob.type === "image/jpeg" ? "jpg" : "webp";
    receiptPath = `${user.id}/${yearMonth}/${expenseId}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from(RECEIPT_BUCKET)
      .upload(receiptPath, imageBlob, {
        contentType: imageBlob.type || "image/webp",
        upsert: true,
      });

    if (uploadError) {
      throw new Error(`Image upload failed: ${uploadError.message}`);
    }
  }

  const { data, error } = await supabase
    .from("expenses")
    .insert({
      id: expenseId,
      user_id: user.id,
      merchant_name: input.merchant_name,
      transaction_date: input.transaction_date,
      total_amount: input.total_amount,
      currency: input.currency,
      category: input.category,
      items: input.items,
      notes: input.notes,
      tags: input.tags,
      receipt_image_path: receiptPath,
      status: input.status,
    })
    .select("*")
    .single();

  if (error) {
    // Best-effort cleanup if DB insert failed after upload
    if (receiptPath) {
      await supabase.storage.from(RECEIPT_BUCKET).remove([receiptPath]);
    }
    throw new Error(error.message);
  }

  return normalizeExpenseRow(data);
}

export async function createBatchExpensesWithReceipt(
  inputs: Omit<ExpenseInput, "receipt_image_path">[],
  imageBlob?: Blob | null
): Promise<Expense[]> {
  if (inputs.length === 0) {
    throw new Error("No expenses selected to save.");
  }

  const supabase = createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new Error("Please sign in to save expenses.");
  }

  let receiptPath: string | null = null;
  if (imageBlob) {
    const batchId = crypto.randomUUID();
    const yearMonth = (
      inputs[0].transaction_date || new Date().toISOString().slice(0, 10)
    ).slice(0, 7);
    const ext = imageBlob.type === "image/jpeg" ? "jpg" : "webp";
    receiptPath = `${user.id}/${yearMonth}/${batchId}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from(RECEIPT_BUCKET)
      .upload(receiptPath, imageBlob, {
        contentType: imageBlob.type || "image/webp",
        upsert: true,
      });

    if (uploadError) {
      throw new Error(`Image upload failed: ${uploadError.message}`);
    }
  }

  const rowsToInsert = inputs.map((input) => ({
    id: crypto.randomUUID(),
    user_id: user.id,
    merchant_name: input.merchant_name,
    transaction_date: input.transaction_date,
    total_amount: input.total_amount,
    currency: input.currency,
    category: input.category,
    items: input.items,
    notes: input.notes,
    tags: input.tags,
    receipt_image_path: receiptPath,
    status: input.status,
  }));

  const { data, error } = await supabase
    .from("expenses")
    .insert(rowsToInsert)
    .select("*");

  if (error) {
    if (receiptPath) {
      await supabase.storage.from(RECEIPT_BUCKET).remove([receiptPath]);
    }
    throw new Error(error.message);
  }

  return (data ?? []).map(normalizeExpenseRow);
}

export async function updateExpense(
  id: string,
  updates: Partial<ExpenseInput>
): Promise<Expense> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("expenses")
    .update({
      merchant_name: updates.merchant_name,
      transaction_date: updates.transaction_date,
      total_amount: updates.total_amount,
      currency: updates.currency,
      category: updates.category,
      items: updates.items,
      notes: updates.notes,
      tags: updates.tags,
      status: updates.status,
    })
    .eq("id", id)
    .select("*")
    .single();

  if (error) throw new Error(error.message);
  return normalizeExpenseRow(data);
}

export async function deleteExpense(
  id: string,
  receiptImagePath?: string | null
): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase.from("expenses").delete().eq("id", id);
  if (error) throw new Error(error.message);

  if (receiptImagePath) {
    await supabase.storage.from(RECEIPT_BUCKET).remove([receiptImagePath]);
  }
}

export async function getReceiptSignedUrl(
  path: string,
  expiresInSeconds = 3600
): Promise<string | null> {
  const supabase = createClient();
  const { data, error } = await supabase.storage
    .from(RECEIPT_BUCKET)
    .createSignedUrl(path, expiresInSeconds);

  if (error) return null;
  return data?.signedUrl ?? null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeExpenseRow(row: any): Expense {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    merchant_name: String(row.merchant_name ?? ""),
    transaction_date: String(row.transaction_date ?? "").slice(0, 10),
    total_amount: Number(row.total_amount ?? 0),
    currency: (row.currency ?? "HKD") as Expense["currency"],
    category: (row.category ?? "other") as Expense["category"],
    items: Array.isArray(row.items) ? row.items : [],
    notes: String(row.notes ?? ""),
    tags: Array.isArray(row.tags) ? row.tags : [],
    receipt_image_path: row.receipt_image_path ?? null,
    local_image_id: null,
    image_hash: row.image_hash ?? null,
    is_warranty: Boolean(row.is_warranty ?? false),
    warranty_months: Number(row.warranty_months ?? 0),
    is_recurring: Boolean(row.is_recurring ?? false),
    status: row.status === "draft" ? "draft" : "confirmed",
    sync_status: "synced",
    is_deleted: false,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}
