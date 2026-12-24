import { describe, expect, it } from "vitest";
import { computeTwoWayReconciliation, scoreReconciliationMatch } from "@/lib/reconciliation";
import { computeMonthlyCloseSummary } from "@/lib/monthly-close";
import type { Expense, StatementTxn } from "@/lib/types/expense";

const expense = (patch: Partial<Expense> = {}): Expense => ({
  id: "e1", user_id: "local", ledger_id: "local-default", account_id: "bank", type: "expense",
  merchant_name: "Cafe", transaction_date: "2026-12-20", total_amount: 100,
  currency: "HKD", category: "food", items: [], notes: "", tags: [], receipt_image_path: null,
  status: "confirmed", sync_status: "local_only", created_at: "", updated_at: "", ...patch,
});
const txn = (patch: Partial<StatementTxn> = {}): StatementTxn => ({
  id: "t1", ledger_id: "local-default", account_id: "bank", txn_time: "2026-12-20", merchant: "Cafe",
  amount: 100, currency: "HKD", direction: "out", source: "bank_csv", external_id: "ref",
  match_status: "unmatched", import_batch_id: "batch", created_at: "", ...patch,
});
const reconcile = (t: StatementTxn, es: Expense[]) => computeTwoWayReconciliation([t], es).statementResults[0];

describe("Beta reconciliation regressions", () => {
  it("rejects nominally equivalent amounts in different currencies", () => {
    expect(scoreReconciliationMatch(txn(), expense({currency: "USD"}))).toBe(-1);
  });
  it("never matches across accounts or ledgers, or matches a draft", () => {
    for (const e of [expense({account_id: "cash"}), expense({ledger_id: "sandbox"}), expense({status: "draft"})]) {
      expect(reconcile(txn(), [e]).bestExpense).toBeNull();
    }
  });
  it("does not use mixed-currency receipts in a combination", () => {
    expect(reconcile(txn(), [expense({id: "a", total_amount: 40}), expense({id: "b", total_amount: 60, currency: "USD"})]).bestExpense).toBeNull();
  });
  it("preserves ambiguity as review rather than an automatic match", () => {
    expect(reconcile(txn(), [expense(), expense({id: "e2"})]).bucket).toBe("pending_review");
  });
  it("matches inbound refunds and does not use outgoing expenses", () => {
    expect(reconcile(txn({direction: "in"}), [expense({type: "refund"})]).bestExpense?.id).toBe("e1");
    expect(reconcile(txn({direction: "in"}), [expense({total_amount: 40}), expense({id: "b", total_amount: 60})]).bestExpense).toBeNull();
  });
  it("invalidates deleted or missing confirmed links", () => {
    expect(reconcile(txn({match_status: "matched", matched_expense_id: "missing"}), []).bucket).toBe("unmatched");
  });
  it("does not count a direct statement import without evidence as proof", () => {
    const result = computeMonthlyCloseSummary({month: "2026-12", primaryCurrency: "HKD", expenses: [expense()], statementTxns: [txn({match_status: "matched", matched_expense_id: "e1"})]});
    expect(result.matchedCount).toBe(1);
    expect(result.evidenceCoveragePct).toBe(0);
    expect(result.missingReceiptCount).toBe(1);
    expect(result.pendingCount).toBe(1);
  });
});

import JSZip from "jszip";
import { buildBackupManifest, restoreFullArchive, type FullBackupDataPayload } from "@/lib/full-backup";

describe("Backup restore preflight", () => {
  const data: FullBackupDataPayload = {expenses: [], accounts: [], categories: [], rules: [], budgets: [], statement_txns: [], monthly_closures: [], settings: {}};
  it("rejects a bad archive checksum before opening IndexedDB", async () => {
    const {manifest} = await buildBackupManifest(data, []);
    await expect(restoreFullArchive({manifest, data, zip: new JSZip(), checksumValid: false, invalidRowsSkipped: 0}, "replace")).rejects.toThrow("checksum mismatch");
  });
  it("rejects a corrupt image before clearing any local table", async () => {
    const {manifest} = await buildBackupManifest(data, [{id: "image", sha256: "a".repeat(64), mime_type: "image/webp", file: "images/image.webp", created_at: ""}]);
    const zip = new JSZip();
    zip.file("images/image.webp", "corrupted");
    await expect(restoreFullArchive({manifest, data, zip, checksumValid: true, invalidRowsSkipped: 0}, "replace")).rejects.toThrow("Image checksum mismatch");
  });
});

import { allocateAmount, createFxSnapshot, reportingAmount, netReportingAmount } from "@/lib/ledger-money";
describe("Shared ledger calculation", () => {
  const rates = {USD:1, HKD:8, CNY:7};
  it("does not interpret a legacy HKD snapshot as CNY", () => {
    expect(reportingAmount(expense({currency:"USD",base_amount:800}), "CNY", rates)).toBe(700);
    expect(reportingAmount(expense({currency:"USD",base_amount:800,base_currency:"HKD"}), "HKD", rates)).toBe(800);
    expect(reportingAmount(expense({currency:"USD",base_amount:800,base_currency:"HKD"}), "CNY", rates)).toBe(700);
  });
  it("applies signed expense semantics consistently, excluding drafts", () => {
    const rows = [expense(), expense({type:"refund",total_amount:20}), expense({type:"income"}), expense({type:"transfer"}), expense({status:"draft"})];
    expect(rows.reduce((s,e)=>s+netReportingAmount(e,"HKD",rates),0)).toBe(80);
    expect(createFxSnapshot(100,"USD","HKD",rates,"2026-12-20")).toMatchObject({base_amount:800,base_currency:"HKD",fx_rate:8});
  });
});

describe("Atomic split allocation", () => {
  it("preserves the original total including tax, discount and rounding", () => {
    expect(allocateAmount(100, [1,1,1])).toEqual([33.34,33.33,33.33]);
    expect(allocateAmount(10.01, [2,3])).toEqual([4,6.01]);
    expect(allocateAmount(11, [0,2])).toEqual([0,11]);
    expect(() => allocateAmount(10,[0,0])).toThrow();
  });
});

import { canPushAgainstRemote } from "@/lib/db/sync-mapper";
describe("Cloud optimistic concurrency", () => {
  it("only permits a push against the exact known server revision", () => {
    const remote = expense({user_id:"owner",version:4,updated_at:"2026-12-24T01:00:00Z"});
    const local = expense({user_id:"owner",version:5,sync_base_version:4,sync_base_updated_at:remote.updated_at});
    expect(canPushAgainstRemote(local,remote)).toBe(true);
    expect(canPushAgainstRemote({...local,sync_base_version:undefined},remote)).toBe(false);
    expect(canPushAgainstRemote(local,{...remote,version:5})).toBe(false);
    expect(canPushAgainstRemote(local,{...remote,updated_at:"2026-12-24T01:01:00Z"})).toBe(false);
    expect(canPushAgainstRemote(local,{...remote,user_id:"other"})).toBe(false);
  });
});
