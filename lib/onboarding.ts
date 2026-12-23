export type TaskId =
  | "first_receipt"
  | "three_receipts"
  | "first_budget"
  | "first_import"
  | "first_month_close"
  | "first_backup"
  | "install_pwa";

export interface OnboardingState {
  version: 1;
  startedAt: string;
  sandbox: boolean;
  visits: number;
  tasks: Partial<Record<TaskId, { done: boolean; at?: string }>>;
  dismissed: Partial<Record<TaskId, string>>;
  seenHelp: string[];
}

export type OnboardEventName =
  | "welcome_view"
  | "path_pick"
  | "first_scan_start"
  | "first_scan_success"
  | "first_scan_fail"
  | "task_complete"
  | "coach_dismiss"
  | "help_open"
  | "sandbox_enter"
  | "sandbox_exit";

export interface OnboardEvent {
  name: OnboardEventName;
  at: string;
  props?: Record<string, string | number | boolean>;
}

export type TermKey =
  | "proof"
  | "statement"
  | "reconcile"
  | "coverage"
  | "gap"
  | "monthly_close"
  | "rollover"
  | "local_first";

export interface GlossaryTerm {
  key: TermKey;
  labelZh: string;
  labelEn: string;
  summaryZh: string;
  summaryEn: string;
  exampleZh: string;
  exampleEn: string;
}

export const GLOSSARY_TERMS: Record<TermKey, GlossaryTerm> = {
  proof: {
    key: "proof",
    labelZh: "凭证",
    labelEn: "Proof / Receipt",
    summaryZh: "这笔消费留下的证明（小票照片、截图、电子发票）。",
    summaryEn: "Evidence of a purchase (paper receipt photo, screenshot, or e-invoice).",
    exampleZh: "例如：星巴克那张纸质小票",
    exampleEn: "e.g. Your Starbucks paper receipt",
  },
  statement: {
    key: "statement",
    labelZh: "账单流水",
    labelEn: "Statement",
    summaryZh: "银行、支付宝或微信导出的“钱进出记录”。",
    summaryEn: "Official transaction log exported from your bank, Alipay, or WeChat.",
    exampleZh: "例如：10 月信用卡 CSV 或银行 PDF 月结单",
    exampleEn: "e.g. October credit card CSV or bank PDF eStatement",
  },
  reconcile: {
    key: "reconcile",
    labelZh: "对账",
    labelEn: "Reconciliation",
    summaryZh: "把账单流水和你手上的凭证一一对上，找出漏记和差额。",
    summaryEn: "Matching imported statement lines against your receipts to spot gaps.",
    exampleZh: "例如：42 笔流水对上 30 张小票",
    exampleEn: "e.g. 30 receipts matched out of 42 statement lines",
  },
  coverage: {
    key: "coverage",
    labelZh: "覆盖率",
    labelEn: "Evidence Coverage",
    summaryZh: "有凭证支持的笔数 ÷ 本月应核对总笔数。",
    summaryEn: "Transactions backed by a receipt ÷ total transactions for the month.",
    exampleZh: "例如：30 / 42 = 71%",
    exampleEn: "e.g. 30 / 42 = 71%",
  },
  gap: {
    key: "gap",
    labelZh: "缺口",
    labelEn: "Missing Gap",
    summaryZh: "账单流水里有扣款，但你没留票的那部分金额。",
    summaryEn: "Charges that appear on your statement with no matching receipt yet.",
    exampleZh: "例如：12 笔，合计 HK$1,240",
    exampleEn: "e.g. 12 transactions totaling HK$1,240",
  },
  monthly_close: {
    key: "monthly_close",
    labelZh: "月结",
    labelEn: "Monthly Close",
    summaryZh: "月底把账和凭证核一遍，保存当月快照，确认没有漏记。",
    summaryEn: "Month-end check locking a verified snapshot and carrying unresolved items forward.",
    exampleZh: "例如：每月 1 号花 3 分钟做一次",
    exampleEn: "e.g. A 3-minute check on the 1st of each month",
  },
  rollover: {
    key: "rollover",
    labelZh: "结转",
    labelEn: "Rollover",
    summaryZh: "上个月没花完的预算余额，自动顺延到本月可用额度里。",
    summaryEn: "Unused budget from last month carried forward into this month's allowance.",
    exampleZh: "例如：预算 5000，花了 4200，带 800 到下月",
    exampleEn: "e.g. Budget 5,000, spent 4,200 → +800 carried over",
  },
  local_first: {
    key: "local_first",
    labelZh: "本地优先",
    labelEn: "Local-First",
    summaryZh: "数据先保存在你的浏览器本地，断网也能记；云同步完全可选。",
    summaryEn: "Data lives in your browser first (works offline); cloud sync is strictly optional.",
    exampleZh: "例如：地铁断网也能拍小票，联网自动识别",
    exampleEn: "e.g. Snap a receipt offline on the MTR; scans automatically when online",
  },
};

export const ONBOARDING_STORAGE_KEY = "slipbook_onboarding_v1";
export const LEGACY_WELCOMED_KEY = "slipbook_welcomed_v1";
const EVENTS_STORAGE_KEY = "slipbook_onboard_events_v1";
const ONBOARDING_EVENT_NAME = "slipbook-onboarding-changed";

export function createDefaultOnboardingState(): OnboardingState {
  return {
    version: 1,
    startedAt: new Date().toISOString(),
    sandbox: false,
    visits: 1,
    tasks: {},
    dismissed: {},
    seenHelp: [],
  };
}

export function loadOnboardingState(): OnboardingState {
  if (typeof window === "undefined") return createDefaultOnboardingState();
  try {
    const raw = localStorage.getItem(ONBOARDING_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as OnboardingState;
      if (parsed && parsed.version === 1) {
        return {
          ...createDefaultOnboardingState(),
          ...parsed,
          tasks: parsed.tasks ?? {},
          dismissed: parsed.dismissed ?? {},
          seenHelp: Array.isArray(parsed.seenHelp) ? parsed.seenHelp : [],
        };
      }
    }
  } catch {
    // fall through
  }

  // Migrate legacy slipbook_welcomed_v1 so returning users are never forced through L0 again
  const state = createDefaultOnboardingState();
  if (localStorage.getItem(LEGACY_WELCOMED_KEY) === "1") {
    state.tasks.first_receipt = { done: true, at: new Date().toISOString() };
    localStorage.removeItem(LEGACY_WELCOMED_KEY);
    saveOnboardingState(state);
  }
  return state;
}

export function saveOnboardingState(next: OnboardingState): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(ONBOARDING_EVENT_NAME));
}

export function markTaskDone(task: TaskId): OnboardingState {
  const cur = loadOnboardingState();
  if (cur.tasks[task]?.done) return cur;
  const next: OnboardingState = {
    ...cur,
    tasks: {
      ...cur.tasks,
      [task]: { done: true, at: new Date().toISOString() },
    },
  };
  saveOnboardingState(next);
  logOnboardEvent("task_complete", { taskId: task });
  return next;
}

export function dismissTaskCoach(task: TaskId): OnboardingState {
  const cur = loadOnboardingState();
  const next: OnboardingState = {
    ...cur,
    dismissed: {
      ...cur.dismissed,
      [task]: new Date().toISOString(),
    },
  };
  saveOnboardingState(next);
  logOnboardEvent("coach_dismiss", { taskId: task });
  return next;
}

export function setSandboxFlag(enabled: boolean): OnboardingState {
  const cur = loadOnboardingState();
  const next: OnboardingState = { ...cur, sandbox: enabled };
  saveOnboardingState(next);
  logOnboardEvent(enabled ? "sandbox_enter" : "sandbox_exit");
  return next;
}

export function incrementVisitCount(): OnboardingState {
  const cur = loadOnboardingState();
  const next: OnboardingState = { ...cur, visits: (cur.visits || 0) + 1 };
  saveOnboardingState(next);
  return next;
}

export function replayOnboarding(): OnboardingState {
  const fresh: OnboardingState = {
    ...createDefaultOnboardingState(),
    visits: loadOnboardingState().visits,
  };
  saveOnboardingState(fresh);
  return fresh;
}

export function logOnboardEvent(
  name: OnboardEventName,
  props?: Record<string, string | number | boolean>
): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(EVENTS_STORAGE_KEY);
    const list: OnboardEvent[] = raw ? JSON.parse(raw) : [];
    list.push({ name, at: new Date().toISOString(), props });
    // Ring buffer of latest 200 events (zero financial amounts or merchant names)
    const trimmed = list.slice(-200);
    localStorage.setItem(EVENTS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

export function getOnboardEvents(): OnboardEvent[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(EVENTS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as OnboardEvent[]) : [];
  } catch {
    return [];
  }
}

export function subscribeOnboarding(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(ONBOARDING_EVENT_NAME, cb);
  return () => window.removeEventListener(ONBOARDING_EVENT_NAME, cb);
}

// =============================================================================
// 7 Pure, Unit-Testable Trigger Predicates (Section 5.3 of Tutorial Design)
// =============================================================================

export interface PredicateContext {
  realExpenseCount: number;
  statementTxnCount: number;
  hasReconcileBuckets: boolean;
  isStandalone: boolean;
  isIOS: boolean;
  dayOfMonth?: number;
}

export function shouldShowWelcome(
  state: OnboardingState,
  ctx: Pick<PredicateContext, "realExpenseCount">
): boolean {
  return (
    !state.sandbox &&
    ctx.realExpenseCount === 0 &&
    !state.tasks.first_receipt?.done
  );
}

export function shouldShowFirstScanCoach(state: OnboardingState): boolean {
  return !state.tasks.first_receipt?.done && !state.dismissed.first_receipt;
}

export function shouldShowProgressCard(
  state: OnboardingState,
  ctx: Pick<PredicateContext, "realExpenseCount">
): boolean {
  return (
    !state.sandbox &&
    ctx.realExpenseCount >= 1 &&
    ctx.realExpenseCount < 3 &&
    !state.dismissed.three_receipts
  );
}

export function shouldShowImportChecklist(
  state: OnboardingState,
  ctx: Pick<PredicateContext, "statementTxnCount">
): boolean {
  return (
    ctx.statementTxnCount === 0 &&
    !state.tasks.first_import?.done &&
    !state.dismissed.first_import
  );
}

export function shouldShowCloseCoach(
  state: OnboardingState,
  ctx: Pick<PredicateContext, "hasReconcileBuckets">
): boolean {
  return (
    ctx.hasReconcileBuckets &&
    !state.tasks.first_month_close?.done &&
    !state.dismissed.first_month_close
  );
}

export function shouldShowBackupReminder(
  state: OnboardingState,
  ctx: Pick<PredicateContext, "realExpenseCount" | "dayOfMonth">
): boolean {
  if (state.dismissed.first_backup) return false;
  if (ctx.realExpenseCount >= 20 && !state.tasks.first_backup?.done) return true;
  if (ctx.realExpenseCount >= 5 && ctx.dayOfMonth === 1) return true;
  return false;
}

export function shouldShowInstallPrompt(
  state: OnboardingState,
  ctx: Pick<PredicateContext, "isStandalone" | "isIOS">
): boolean {
  return (
    !ctx.isStandalone &&
    ctx.isIOS &&
    (state.visits || 0) >= 2 &&
    !state.tasks.install_pwa?.done &&
    !state.dismissed.install_pwa
  );
}
