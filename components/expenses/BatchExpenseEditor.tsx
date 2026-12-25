"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { applyStatementAccount, existingTransferMatches, summarizeBillRows, type StatementDirection } from "@/lib/statement-flow";
import { useLocalApp } from "@/lib/local-mode";
import { db } from "@/lib/db/dexie";
import { INCOME_CATEGORIES, INCOME_OTHER_ID, isIncomeCategoryId, safeIncomeCategoryId } from "@/lib/income";
import React, { useMemo, useState } from "react";
import { Plus, Trash2, Loader2, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CURRENCIES,
  EXPENSE_CATEGORIES,
  formatMoney,
  getTodayISO,
  type Currency,
  type ExpenseCategory,
  type ExpenseItem,
  type TransactionType,
} from "@/lib/types/expense";
import type { ExpenseFormValues } from "./ExpenseForm";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface BatchRow extends ExpenseFormValues {
  _key: string;
  selected: boolean;
  uncertainFields: string[];
  statement_direction?: StatementDirection;
  statement_account_id?: string;
  duplicateAcknowledged?: boolean;
}

interface BatchExpenseEditorProps {
  initialRows: BatchRow[];
  isSubmitting?: boolean;
  onSubmit: (rows: ExpenseFormValues[]) => Promise<void> | void;
  onCancel?: () => void;
}

export function BatchExpenseEditor({
  initialRows,
  isSubmitting = false,
  onSubmit,
  onCancel,
}: BatchExpenseEditorProps) {
  const { t, lang } = useI18n();
  const {activeLedgerId,userId}=useLocalApp();
  const history=useLiveQuery(()=>db.expenses.filter(e=>e.type==="transfer"&&e.status==="confirmed"&&!e.is_deleted&&(e.ledger_id??"local-default")===activeLedgerId&&(e.user_id===userId||e.user_id==="local")).toArray(),[activeLedgerId,userId])??[];
  const accounts = useLiveQuery(()=>db.accounts.filter(a=>!a.archived).toArray(),[]) ?? [];
  const incomeCategories = useLiveQuery(()=>db.categories.filter(c=>c.kind==="income" && isIncomeCategoryId(c.id) && !c.archived).toArray(),[]) ?? INCOME_CATEGORIES;
  const [rows, setRows] = useState<BatchRow[]>(initialRows);
  const [statementId,setStatementId]=useState(initialRows[0]?.statement_account_id??"");
  const [error, setError] = useState<string | null>(null);

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);

  const totals=useMemo(()=>summarizeBillRows(selectedRows,statementId||undefined),[selectedRows,statementId]);
  const updateRow = (key:string,patch:Partial<BatchRow>) => {
    setRows(prev=>prev.map(row=>row._key===key?{...row,...patch,duplicateAcknowledged:patch.duplicateAcknowledged??false}:row));
  };
  const changeStatementAccount=(id:string)=>{
    setStatementId(id);
    setRows(prev=>prev.map(row=>({...applyStatementAccount(row,id,history,accounts),duplicateAcknowledged:false})));
  };
  const changeDirection=(row:BatchRow,direction:StatementDirection)=>{
    updateRow(row._key,applyStatementAccount({...row,statement_direction:direction},row.statement_account_id??(statementId||undefined),history,accounts));
  };
  const changeType=(row:BatchRow,type:TransactionType)=>{
    const direction:StatementDirection=type==="expense"?"out":type==="income"||type==="refund"?"in":row.statement_direction??"unknown";
    updateRow(row._key,applyStatementAccount({...row,type,statement_direction:direction,category_id:type==="income"?INCOME_OTHER_ID:undefined},
      row.statement_account_id??(statementId||undefined),history,accounts));
  };
  const accountChange=(row:BatchRow,field:"account_id"|"to_account_id",id:string)=>{
    const patch:Partial<BatchRow>={[field]:id};
    if(row.type!=="transfer" || (row.statement_direction==="in"&&field==="to_account_id") || (row.statement_direction==="out"&&field==="account_id")) patch.statement_account_id=id;
    updateRow(row._key,patch);
  };

  const removeRow = (key: string) => {
    setRows((prev) => prev.filter((row) => row._key !== key));
  };

  const toggleAll = () => {
    const allSelected = rows.length > 0 && rows.every((r) => r.selected);
    setRows((prev) => prev.map((r) => ({ ...r, selected: !allSelected })));
  };

  const addEmptyRow = () => {
    setRows((prev) => [
      ...prev,
      {
        _key: crypto.randomUUID(),
        selected: true,
        merchant_name: "",
        account_id: statementId||undefined,
        statement_account_id: statementId||undefined,
        statement_direction:"out",
        transaction_date: getTodayISO(),
        total_amount: 0,
        currency: prev[0]?.currency ?? "HKD",
        category: "other",
        items: [] as ExpenseItem[],
        notes: "",
        tags: [],
        uncertainFields: [],
      },
    ]);
  };

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (selectedRows.length === 0) {
      setError(t.scan.batchEmptySelection);
      return;
    }

    for (let i = 0; i < selectedRows.length; i++) {
      const r = selectedRows[i];
      if(!r.account_id || !accounts.some(a=>a.id===r.account_id)){
        setError(`#${i+1}: ${lang==="en"?"Choose the account.":"请选择账单账户。"}`);return;
      }
      if(r.type==="transfer" && (!r.statement_direction || r.statement_direction==="unknown" || !r.statement_account_id)){
        setError(`#${i+1}: ${lang==="en"?"Confirm the statement account and transfer direction.":"请确认所属账户与转账方向。"}`);return;
      }
      if(r.type==="transfer" && existingTransferMatches(r,history).length && !r.duplicateAcknowledged){
        setError(`#${i+1}: ${lang==="en"?"Possible duplicate transfer. Review before saving.":"疑似重复转账，请核对后再保存。"}`);return;
      }
      if (r.type==="transfer" && (!r.account_id || !r.to_account_id || r.account_id===r.to_account_id)) {setError(lang==="en"?"Choose two different transfer accounts.":"请选择两个不同的转账账户。");return;}
      if (!r.merchant_name.trim()) {
        setError(`#${i + 1}: ${t.form.requiredMerchant}`);
        return;
      }
      if (!Number.isFinite(Number(r.total_amount)) || Number(r.total_amount) <= 0) {
        setError(`#${i + 1} (${r.merchant_name}): ${t.form.requiredAmount}`);
        return;
      }
    }

    const payload: ExpenseFormValues[] = selectedRows.map((r) => ({
      type: r.type ?? "expense",
      account_id: r.account_id,
      to_account_id: r.to_account_id,
      category_id: r.type==="income" ? (isIncomeCategoryId(r.category_id) ? r.category_id : INCOME_OTHER_ID) : undefined,
      subcategory_id: r.type==="income" ? null : r.subcategory_id,
      is_warranty: r.is_warranty,
      warranty_months: r.warranty_months,
      is_recurring: r.is_recurring,
      merchant_name: r.merchant_name.trim(),
      transaction_date: r.transaction_date || getTodayISO(),
      total_amount: Number(Number(r.total_amount).toFixed(2)),
      currency: r.currency,
      category: r.type==="income" ? "other" : r.category,
      items: r.type==="income" || r.type==="transfer" ? [] : r.items,
      notes: r.notes.trim(),
      tags: r.tags,
    }));

    await onSubmit(payload);
  };

  return (
    <form onSubmit={handleBatchSubmit} className="space-y-4">
      {/* Summary Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/50 px-3.5 py-2.5 text-xs">
        <div className="space-y-0.5">
          <p className="font-semibold text-sm">
            {t.scan.batchTitle.replace("{count}", String(rows.length))}
          </p>
          <p className="text-muted-foreground">
            {t.scan.batchSelected
              .replace("{selected}", String(selectedRows.length))
              .replace("{total}", String(rows.length))}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={toggleAll}
            disabled={isSubmitting}
            className="h-7 px-2.5 text-xs"
          >
            {t.scan.batchToggleAll}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addEmptyRow}
            disabled={isSubmitting}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.scan.batchAddRow}
          </Button>
        </div>
      </div>

      <div className="rounded-lg border border-border p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">{lang==="en"?"Statement account":"账单所属账户"}</p>
          <Select value={statementId} onValueChange={changeStatementAccount} disabled={isSubmitting}>
            <SelectTrigger className="w-48"><SelectValue placeholder={lang==="en"?"Choose account":"请选择账户"} /></SelectTrigger>
            <SelectContent>{accounts.map(a=><SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">{lang==="en"?"Changing the account updates all rows. Confirm both sides of transfers.":"切换所属账户将统一调整账单，转账仍需确认双方账户。"}</p>
        {totals.map(tot=><div key={tot.currency} className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
          {[[lang==="en"?"Expenses":"支出",tot.expense],[lang==="en"?"Income":"收入",tot.income],[lang==="en"?"Refunds":"退款",tot.refund],[lang==="en"?"Transfers in":"转入",tot.transferIn],[lang==="en"?"Transfers out":"转出",tot.transferOut],[lang==="en"?"Unresolved transfers":"待确认转账",tot.unresolvedTransfer],[lang==="en"?"Net cash flow":"实际收支结余",tot.net],[lang==="en"?"Statement-direction net":"账单方向净额",tot.accountNet]].map(([title,value])=><div key={String(title)} className="rounded-md bg-secondary/40 p-2"><p className="text-muted-foreground">{title}</p><p className="font-mono font-semibold">{formatMoney(Number(value),tot.currency)}</p></div>)}
        </div>)}
        <p className="text-xs text-muted-foreground">{lang==="en"?"Own-account transfers do not affect personal income or spending. Unknown transfers are excluded from directional totals.":"本人账户转账不计入收入和支出；未知方向转账暂不计入方向汇总。"}</p>
      </div>
      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {/* Editable Expense Rows */}
      <div className="space-y-2.5">
        {rows.map((row) => (
          <div
            key={row._key}
            className={cn(
              "rounded-lg border p-3 transition-opacity space-y-2",
              row.selected
                ? "border-border bg-card"
                : "border-border/60 bg-secondary/30 opacity-55"
            )}
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                role="checkbox"
                aria-checked={row.selected}
                onClick={() => updateRow(row._key, { selected: !row.selected })}
                disabled={isSubmitting}
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors",
                  row.selected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-input bg-background"
                )}
              >
                {row.selected && <Check className="h-3.5 w-3.5" />}
              </button>

              <Input
                value={row.merchant_name}
                onChange={(e) =>
                  updateRow(row._key, { merchant_name: e.target.value })
                }
                placeholder={t.form.merchantPlaceholder}
                className="h-8 flex-1 text-sm font-medium"
                disabled={isSubmitting}
              />

              {row.uncertainFields.length > 0 && (
                <Badge variant="warning" className="shrink-0 text-[10px]">
                  {t.form.uncertainBadge}
                </Badge>
              )}

              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => removeRow(row._key)}
                disabled={isSubmitting}
                className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="flex flex-wrap gap-2 pl-7">
              <Select value={row.type??"expense"} onValueChange={v=>changeType(row,v as TransactionType)}>
                <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>{[["expense","支出","Expense"],["income","收入","Income"],["refund","退款","Refund"],["transfer","转账","Transfer"]].map(([id,zh,en])=><SelectItem key={id} value={id}>{lang==="en"?en:zh}</SelectItem>)}</SelectContent>
              </Select>
              {row.type==="transfer" && <Select value={row.statement_direction??"unknown"} onValueChange={v=>changeDirection(row,v as StatementDirection)}>
                <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="unknown">{lang==="en"?"Direction?":"确认流向"}</SelectItem><SelectItem value="in">{lang==="en"?"Into statement":"转入账单账户"}</SelectItem><SelectItem value="out">{lang==="en"?"Out of statement":"转出账单账户"}</SelectItem></SelectContent>
              </Select>}
              <Select value={row.account_id??""} onValueChange={v=>accountChange(row,"account_id",v)}>
                <SelectTrigger className="h-8 w-36 text-xs"><SelectValue placeholder={row.type==="transfer"?(lang==="en"?"From account":"转出账户"):(lang==="en"?"Account":"账户")} /></SelectTrigger>
                <SelectContent>{accounts.map(a=><SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
              </Select>
              {row.type==="transfer" && <Select value={row.to_account_id??""} onValueChange={v=>accountChange(row,"to_account_id",v)}>
                <SelectTrigger className="h-8 w-36 text-xs"><SelectValue placeholder={lang==="en"?"To account":"转入账户"} /></SelectTrigger>
                <SelectContent>{accounts.filter(a=>a.id!==row.account_id).map(a=><SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
              </Select>}
            </div>
            {row.type==="transfer" && <p className="pl-7 text-xs text-muted-foreground">{lang==="en"?"From → To: ":"转出 → 转入："}{accounts.find(a=>a.id===row.account_id)?.name??(lang==="en"?"Unconfirmed":"待确认")} → {accounts.find(a=>a.id===row.to_account_id)?.name??(lang==="en"?"Unconfirmed":"待确认")}</p>}
            {row.type==="transfer" && existingTransferMatches(row,history).length>0 && <label className="pl-7 flex gap-2 text-xs text-amber-700"><input type="checkbox" checked={!!row.duplicateAcknowledged} onChange={e=>updateRow(row._key,{duplicateAcknowledged:e.target.checked})}/>{lang==="en"?"Identical transfer already in ledger. Confirm this is a separate transaction or deselect it.":"账本已有相同转账。若确为另一笔，请勾选确认，否则取消选择。"}</label>}
            <div className="grid grid-cols-12 gap-1.5 pl-7">
              <Input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={row.total_amount || ""}
                onChange={(e) =>
                  updateRow(row._key, {
                    total_amount: Number(e.target.value) || 0,
                  })
                }
                placeholder="0.00"
                className="col-span-4 h-8 font-mono text-xs"
                disabled={isSubmitting}
              />

              <div className="col-span-2">
                <Select
                  value={row.currency}
                  onValueChange={(v) =>
                    updateRow(row._key, { currency: v as Currency })
                  }
                  disabled={isSubmitting}
                >
                  <SelectTrigger className="h-8 w-full px-2 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CURRENCIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Input
                type="date"
                value={row.transaction_date}
                onChange={(e) =>
                  updateRow(row._key, { transaction_date: e.target.value })
                }
                className="col-span-3 h-8 px-2 text-xs font-mono"
                disabled={isSubmitting}
              />

              <div className="col-span-3">
                {row.type==="income" ? <Select key="income-category" value={safeIncomeCategoryId(row.category_id)} onValueChange={v=>{if(isIncomeCategoryId(v))updateRow(row._key,{category_id:v});}}>
                  <SelectTrigger className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{incomeCategories.map(c=><SelectItem key={c.id} value={c.id}>{lang==="en"?c.name_en:c.name}</SelectItem>)}</SelectContent>
                </Select> : row.type!=="transfer" && <Select
                  key="expense-category" value={row.category}
                  onValueChange={(v) => {
                    if(EXPENSE_CATEGORIES.includes(v as ExpenseCategory)) updateRow(row._key, { category: v as ExpenseCategory });
                  }}
                  disabled={isSubmitting}
                >
                  <SelectTrigger className="h-8 w-full px-2 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPENSE_CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {t.categories[cat]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Actions */}
      <div className="flex flex-col sm:flex-row gap-2 pt-2">
        <Button
          type="submit"
          disabled={isSubmitting || selectedRows.length === 0}
          className="flex-1 h-10"
        >
          {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {isSubmitting
            ? t.scan.saving
            : t.scan.batchSaveBtn.replace(
                "{count}",
                String(selectedRows.length)
              )}
        </Button>
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={isSubmitting}
            className="h-10"
          >
            {t.scan.retake}
          </Button>
        )}
      </div>
    </form>
  );
}
