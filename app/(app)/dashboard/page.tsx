"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ScanLine,
  ArrowRight,
  FileText,
  Loader2,
  SlidersHorizontal,
  Share2,
  CalendarPlus,
  Bell,
} from "lucide-react";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { db } from "@/lib/db/dexie";
import { fetchAiEndpoint } from "@/lib/api-client";
import { seedSampleExpenses } from "@/lib/sample-data";
import { convertAmount } from "@/lib/exchange-rates";
import { incomeCategoryLabel } from "@/lib/income";
import { reportingAmount, netReportingAmount, summarizeCashFlow } from "@/lib/ledger-money";
import { computeBudgetForecast } from "@/lib/budget-forecast";
import { computeMonthlyCloseSummary } from "@/lib/monthly-close";
import { TermTip } from "@/components/onboarding/TermTip";
import { CoachCard } from "@/components/onboarding/CoachCard";
import {
  shouldShowBackupReminder,
  shouldShowProgressCard,
} from "@/lib/onboarding";
import { localDateISO, spendingTrend } from "@/lib/spending-trends";
import { detectSubscriptions, upcomingSubscriptions } from "@/lib/subscriptions";
import {
  downloadIcsReminders,
  type CalendarReminderEvent,
} from "@/lib/ics-export";
import { downloadMonthlyShareCard } from "@/lib/share-card";
import {
  CATEGORY_BADGE_STYLES,
  CATEGORY_COLORS,
  formatMoney,
  type Expense,
  type ExpenseCategory,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";
import { cn } from "@/lib/utils";

type Period = "month" | "30d" | "all";

export default function DashboardPage() {
  const { t, lang } = useI18n();
  const {
    primaryCurrency,
    rates,
    isOnline,
    isOfflineFx,
    activeLedgerId,
    userId,
    onboarding,
  } = useLocalApp();

  const [period, setPeriod] = useState<Period>("month");
  const [digestType, setDigestType] = useState<"weekly" | "monthly">("weekly");
  const [generatingDigest, setGeneratingDigest] = useState(false);
  const [digestError, setDigestError] = useState<string | null>(null);

  const allExpenses =
    useLiveQuery(
      () =>
        db.expenses
          .orderBy("transaction_date")
          .reverse()
          .filter(
            (e) =>
              !e.is_deleted &&
              (e.user_id === "local" || e.user_id === userId) && (e.ledger_id || "local-default") === activeLedgerId &&
              e.status !== "draft"
          )
          .toArray(),
      [activeLedgerId, userId]
    ) ?? [];

  const incomeCategories = useLiveQuery(()=>db.categories.filter(c=>c.kind==="income").toArray(),[]) ?? [];
  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.toArray(), []) ?? [];
  const statementTxns = useLiveQuery(() => db.statement_txns.filter((t) => t.ledger_id === activeLedgerId).toArray(), [activeLedgerId]) ?? [];
  const monthlyClosures = useLiveQuery(() => db.monthly_closures.toArray(), []) ?? [];
  const reports =
    useLiveQuery(() => db.reports.orderBy("created_at").reverse().toArray(), []) ??
    [];

  const currentMonthKey = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }, []);

  const currentClosure = useMemo(
    () => monthlyClosures.find((c) => c.month === currentMonthKey) ?? null,
    [monthlyClosures, currentMonthKey]
  );

  const monthlyClose = useMemo(
    () =>
      computeMonthlyCloseSummary({
        month: currentMonthKey,
        expenses: allExpenses,
        statementTxns,
        primaryCurrency,
        rates,
      }),
    [currentMonthKey, allExpenses, statementTxns, primaryCurrency, rates]
  );

  const toPrimary = React.useCallback(
    (e: Expense, signed = true) => {
      return signed ? netReportingAmount(e, primaryCurrency, rates) : Math.abs(reportingAmount(e, primaryCurrency, rates));
    },
    [primaryCurrency, rates]
  );

  const startDate = useMemo(() => getStartDateForPeriod(period), [period]);

  const expenses = useMemo(() => {
    const today = localDateISO(new Date());
    return allExpenses.filter(e=>e.transaction_date<=today && (!startDate || e.transaction_date>=startDate));
  }, [allExpenses, startDate]);

  const cashFlow=useMemo(()=>summarizeCashFlow(expenses,primaryCurrency,rates),[expenses,primaryCurrency,rates]);
  const netSpending=cashFlow.spending;
  const totalIncome=cashFlow.income;

  const spendTxCount = useMemo(
    () => expenses.filter((e) => (e.type ?? "expense") === "expense").length,
    [expenses]
  );
  const avgAmount = spendTxCount > 0 ? Math.max(0, netSpending) / spendTxCount : 0;

  // This month & previous month for Budget Forecast + Rollover
  const [now] = useState(() => new Date());
  const todayISO = localDateISO(now);
  const monthEnd = localDateISO(new Date(now.getFullYear(), now.getMonth()+1, 0));
  const thisMonthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonthStart = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, "0")}-01`;

  const thisMonthExpenses = useMemo(
    () => allExpenses.filter((e) => e.transaction_date >= thisMonthStart && e.transaction_date <= todayISO),
    [allExpenses, thisMonthStart, todayISO]
  );
  const prevMonthSpent = useMemo(
    () =>
      allExpenses
        .filter(
          (e) =>
            e.transaction_date >= prevMonthStart &&
            e.transaction_date < thisMonthStart
        )
        .reduce((s, e) => s + toPrimary(e, true), 0),
    [allExpenses, prevMonthStart, thisMonthStart, toPrimary]
  );

  const thisMonthNetSpend = useMemo(
    () =>
      Math.max(
        0,
        thisMonthExpenses.reduce((s, e) => s + toPrimary(e, true), 0)
      ),
    [thisMonthExpenses, toPrimary]
  );

  const hasPreviousMonthData = allExpenses.some(e => e.transaction_date >= prevMonthStart &&
    e.transaction_date < thisMonthStart && ["expense", "refund"].includes(e.type ?? "expense"));
  const subscriptions = useMemo(() => detectSubscriptions(allExpenses, todayISO), [allExpenses, todayISO]);
  const expectedCharges = useMemo(() => upcomingSubscriptions(subscriptions, todayISO, monthEnd)
    .reduce((sum, sub) => sum + convertAmount(sub.average_amount, sub.currency, primaryCurrency, rates), 0),
    [subscriptions, todayISO, monthEnd, primaryCurrency, rates]);
  const trend = useMemo(() => spendingTrend(allExpenses, primaryCurrency, rates, now), [allExpenses, primaryCurrency, rates, now]);
  const totalBudgetRecord = budgets.find((b) => b.category === "total");
  const totalForecast = useMemo(() => {
    if (!totalBudgetRecord) return null;
    const limit = convertAmount(
      totalBudgetRecord.monthly_limit,
      totalBudgetRecord.currency,
      primaryCurrency,
      rates
    );
    return computeBudgetForecast({
      monthlyLimit: limit,
      spentThisMonth: thisMonthNetSpend,
      previousMonthSpent: hasPreviousMonthData ? Math.max(0, prevMonthSpent) : undefined,
      upcomingCharges: expectedCharges,
      now,
      rolloverEnabled: Boolean(totalBudgetRecord.rollover),
    });
  }, [totalBudgetRecord, primaryCurrency, rates, thisMonthNetSpend, prevMonthSpent, hasPreviousMonthData, expectedCharges, now]);

  const thisMonthByCategory = useMemo(() => {
    const map = new Map<ExpenseCategory, number>();
    for (const e of thisMonthExpenses) {
      const val = toPrimary(e, true);
      if (val !== 0) {
        map.set(e.category, (map.get(e.category) ?? 0) + val);
      }
    }
    return map;
  }, [thisMonthExpenses, toPrimary]);

  const categoryData = useMemo(() => {
    const map = new Map<ExpenseCategory, number>();
    for (const e of expenses) {
      const val = toPrimary(e, true);
      if (val !== 0) {
        map.set(e.category, (map.get(e.category) ?? 0) + val);
      }
    }
    return Array.from(map.entries())
      .filter(([, val]) => val > 0)
      .map(([cat, value]) => ({
        key: cat,
        name: t.categories[cat],
        value: Number(value.toFixed(2)),
      }))
      .sort((a, b) => b.value - a.value);
  }, [expenses, toPrimary, t.categories]);

  const dailyData = useMemo(() => {
    const map = new Map<string, Record<string, number | string>>();
    for (const e of expenses) {
      const val = toPrimary(e, true);
      if (val <= 0) continue;
      const day = e.transaction_date;
      const entry = map.get(day) ?? { date: day.slice(5) };
      entry[e.category] = Number(
        ((Number(entry[e.category]) || 0) + val).toFixed(2)
      );
      map.set(day, entry);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([, row]) => row);
  }, [expenses, toPrimary]);

  const activeCategories = useMemo(
    () => categoryData.map((c) => c.key),
    [categoryData]
  );

  // In-app reminders + .ics export events
  const upcomingReminders = useMemo<CalendarReminderEvent[]>(() => {
    const list: CalendarReminderEvent[] = [];
    const today = new Date();

    for (const acc of accounts) {
      if (acc.type === "credit" && acc.due_day && !acc.archived) {
        const day = Math.min(acc.due_day, new Date(today.getFullYear(), today.getMonth()+1,0).getDate());
        const due = new Date(today.getFullYear(), today.getMonth(), day);
        if (localDateISO(due) < todayISO) {
          const nextMonth = new Date(today.getFullYear(),today.getMonth()+1,1);
          nextMonth.setDate(Math.min(acc.due_day,new Date(nextMonth.getFullYear(),nextMonth.getMonth()+1,0).getDate()));
          due.setTime(nextMonth.getTime());
        }
        const dueISO = localDateISO(due);
        list.push({
          uid: `due-${acc.id}-${dueISO}`,
          title: `${acc.name} ${lang === "en" ? "Payment Due" : "信用卡还款日"}`,
          description: `${acc.name} due day`,
          dateISO: dueISO,
        });
      }
    }

    const subs = upcomingSubscriptions(subscriptions, todayISO);
    for (const s of subs.slice(0, 5)) {
      list.push({
        uid: `sub-${s.id}-${s.next_expected_date}`,
        title: `${s.merchant_name} ${lang === "en" ? "Renewal" : "订阅扣款"} (${formatMoney(s.average_amount, s.currency)})`,
        description: `Expected ${s.cadence} charge`,
        dateISO: s.next_expected_date,
      });
    }

    for (const e of allExpenses.filter((x) => x.is_warranty)) {
      const expDate = new Date(e.transaction_date);
      expDate.setMonth(expDate.getMonth() + (e.warranty_months || 12));
      const daysLeft = Math.ceil((expDate.getTime() - Date.now()) / 86400000);
      if (daysLeft > 0 && daysLeft <= 45) {
        list.push({
          uid: `warranty-${e.id}`,
          title: `${e.merchant_name} ${lang === "en" ? "Warranty Expires" : "保修即将到期"}`,
          description: `Purchased ${e.transaction_date}`,
          dateISO: expDate.toISOString().slice(0, 10),
        });
      }
    }

    return list.sort((a, b) => a.dateISO.localeCompare(b.dateISO)).slice(0, 6);
  }, [accounts, allExpenses, lang, subscriptions, todayISO]);

  const latestDigest = useMemo(
    () => reports.find((r) => r.period_type === digestType) ?? null,
    [reports, digestType]
  );

  const handleGenerateDigest = async () => {
    if (!isOnline || allExpenses.length === 0) return;
    setGeneratingDigest(true);
    setDigestError(null);

    try {
      const days = digestType === "monthly" ? 30 : 7;
      const curStart = new Date(Date.now() - (days - 1) * 86400000)
        .toISOString()
        .slice(0, 10);
      const prevStart = new Date(Date.now() - (days * 2 - 1) * 86400000)
        .toISOString()
        .slice(0, 10);

      const curRows = allExpenses.filter((e) => e.transaction_date >= curStart);
      const prevRows = allExpenses.filter(
        (e) => e.transaction_date >= prevStart && e.transaction_date < curStart
      );

      const curTotal = Number(
        curRows.reduce((s, e) => s + toPrimary(e, true), 0).toFixed(2)
      );
      const prevTotal = Number(
        prevRows.reduce((s, e) => s + toPrimary(e, true), 0).toFixed(2)
      );

      const res = await fetchAiEndpoint("/api/ai/digest", {
        summary: {
          currency: primaryCurrency,
          periodDays: days,
          currentNetSpend: curTotal,
          previousNetSpend: prevTotal,
          transactionCount: curRows.length,
          topCategory: categoryData[0] ?? null,
        },
        lang,
        periodType: digestType,
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Digest failed");
      }

      await db.reports.put({
        id: `${digestType}-${new Date().toISOString().slice(0, 10)}`,
        period_type: digestType,
        period_label: digestType === "monthly" ? "30d" : "7d",
        summary_json: "{}",
        insight_text: json.insight,
        created_at: new Date().toISOString(),
      });
    } catch (err) {
      setDigestError(err instanceof Error ? err.message : "Failed");
    } finally {
      setGeneratingDigest(false);
    }
  };

  const handleShareCard = () => {
    const total = Math.max(0.01, netSpending);
    void downloadMonthlyShareCard({
      monthLabel: thisMonthStart.slice(0, 7),
      currency: primaryCurrency,
      totalSpent: Math.max(0, netSpending),
      receiptCount: spendTxCount,
      topCategories: categoryData.map((c) => ({
        key: c.key,
        label: c.name,
        amount: c.value,
        pct: Math.round((c.value / total) * 100),
      })),
      insightText: latestDigest?.insight_text,
    });
  };

  const periods: { id: Period; label: string }[] = [
    { id: "month", label: t.dashboard.periodMonth },
    { id: "30d", label: t.dashboard.period30d },
    { id: "all", label: t.dashboard.periodAll },
  ];

  // Clean empty state for first-time users: hide $0 budget forecast, reminders, and summary cards
  if (allExpenses.length === 0 && budgets.length === 0) {
    return (
      <div className="mx-auto max-w-xl py-8 space-y-6">
        <Card className="py-10">
          <CardContent className="flex flex-col items-center justify-center gap-4 text-center">
            <h1 className="text-xl font-semibold tracking-tight">
              {t.dashboard.emptyTitle}
            </h1>
            <p className="max-w-sm text-sm text-muted-foreground leading-relaxed">
              {lang === "en"
                ? "Snap a receipt, import an Alipay/WeChat statement, or load sample data to explore Slipbook. Everything stays locally on your device."
                : "拍一张小票开始记账，或者先加载示例账单逛一逛。所有数据默认只保存在你的设备本地，无需注册。"}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <Button asChild className="rounded-xl gap-1.5">
                <Link href="/scan">
                  <ScanLine className="h-4 w-4" />
                  {t.dashboard.scanNow}
                </Link>
              </Button>
              <Button
                variant="outline"
                className="rounded-xl"
                onClick={() => void seedSampleExpenses()}
              >
                {lang === "en" ? "Load Sample Data" : "加载示例账单体验"}
              </Button>
              <Button asChild variant="outline"><Link href="/scan?type=income">{lang==="en"?"Record income":"记收入"}</Link></Button>
              <Button variant="outline" asChild className="rounded-xl text-xs">
                <Link href="/settings#budgets">{lang === "en" ? "Set budget" : "设置预算"}</Link>
              </Button>
              <Button variant="ghost" asChild className="rounded-xl text-xs">
                <Link href="/reconcile">
                  {lang === "en" ? "Import Statement CSV" : "导入支付宝/微信账单"}
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {t.dashboard.title}
          </h1>
          <p className="text-xs text-muted-foreground flex items-center gap-1.5 flex-wrap">
            <span>
              {lang === "en"
                ? `Net spending in ${primaryCurrency} (refunds deducted, transfers excluded)`
                : `净支出统计（${primaryCurrency} · 已扣减退款并排除转账）`}
            </span>
            {isOfflineFx && (
              <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
                {lang === "en" ? "Offline FX est." : "离线估算汇率"}
              </Badge>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          {expenses.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={handleShareCard}
              className="h-8 gap-1.5 text-xs"
            >
              <Share2 className="h-3.5 w-3.5" />
              {lang === "en" ? "Share Card" : "月报图卡"}
            </Button>
          )}
          <div className="inline-flex rounded-lg border border-border p-0.5 bg-secondary/50">
            {periods.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriod(p.id)}
                className={cn(
                  "rounded-md px-3 py-1 text-xs font-medium transition-colors",
                  period === p.id
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* L1 Progress Card (1-2 receipts) */}
      <CoachCard
        task="three_receipts"
        when={shouldShowProgressCard(onboarding, {
          realExpenseCount: allExpenses.length,
        })}
        title={
          lang === "en"
            ? `${3 - allExpenses.length} more receipt${3 - allExpenses.length > 1 ? "s" : ""} to unlock your weekly summary`
            : `再记 ${3 - allExpenses.length} 笔，解锁「本周小结」`
        }
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono tracking-widest text-sm">
            {"●".repeat(Math.min(3, allExpenses.length))}
            {"○".repeat(Math.max(0, 3 - allExpenses.length))}
          </span>
          <Button asChild size="sm" className="h-7 text-xs">
            <Link href="/scan">{lang === "en" ? "Add Another" : "再记一笔"}</Link>
          </Button>
        </div>
      </CoachCard>

      {/* Monthly Backup Reminder (>= 20 receipts or 1st of month) */}
      <CoachCard
        task="first_backup"
        when={shouldShowBackupReminder(onboarding, {
          realExpenseCount: allExpenses.length,
          dayOfMonth: new Date().getDate(),
        })}
        title={
          lang === "en"
            ? "Time to save a Full ZIP Backup"
            : "建议现在导出一份全量 ZIP 备份（含小票原图）"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">
            {lang === "en"
              ? "Your ledger now holds valuable proof. Export a verified ZIP backup to keep it safe across devices."
              : "你的账本已经积累了不少重要凭证，建议导出带校验清单的 ZIP 备份包留存。"}
          </span>
          <Button asChild size="sm" variant="outline" className="h-7 text-xs">
            <Link href="/settings">
              {lang === "en" ? "Backup Now →" : "去导出备份 →"}
            </Link>
          </Button>
        </div>
      </CoachCard>

      {/* Monthly Close Hero Card — Core Positioning */}
      <Card className="border-border bg-secondary/35 py-4 gap-2">
        <CardContent className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground inline-flex items-center">
                {lang === "en" ? "Monthly Close" : "本月月结进度"}
                <TermTip term="monthly_close" />
              </span>
              {currentClosure ? (
                <Badge
                  variant="outline"
                  className="border-emerald-300 bg-emerald-50 text-emerald-700 text-[10px]"
                >
                  {lang === "en"
                    ? `Closed · ${currentClosure.evidence_coverage_pct}% verified`
                    : `已关账 · ${currentClosure.evidence_coverage_pct}% 有凭证`}
                </Badge>
              ) : (
                <span className="inline-flex items-center">
                  <Badge variant="outline" className="text-[10px]">
                    {lang === "en"
                      ? `${monthlyClose.evidenceCoveragePct}% with proof`
                      : `凭证覆盖率 ${monthlyClose.evidenceCoveragePct}%`}
                  </Badge>
                  <TermTip term="coverage" />
                </span>
              )}
            </div>
            <p className="text-sm font-medium leading-snug">
              {lang === "en"
                ? `${monthlyClose.monthLabelEn}: ${monthlyClose.totalCount} ${monthlyClose.hasStatements ? "statement txns" : "expenses"}, ${monthlyClose.matchedCount} ${monthlyClose.hasStatements ? "confirmed matches" : "with proof"}; ${monthlyClose.pendingCount} pending (${monthlyClose.missingReceiptCount} without receipts, ${formatMoney(monthlyClose.missingReceiptAmount, primaryCurrency)}).`
                : `${monthlyClose.monthLabelZh}：${monthlyClose.hasStatements ? "账单" : "记录"}共 ${monthlyClose.totalCount} 笔，${monthlyClose.hasStatements ? "已确认关联" : "已有凭证"} ${monthlyClose.matchedCount} 笔；还有 ${monthlyClose.pendingCount} 笔待处理，其中 ${monthlyClose.missingReceiptCount} 笔缺少凭证，涉及 ${formatMoney(monthlyClose.missingReceiptAmount, primaryCurrency)}。`}
            </p>
          </div>
          <Button
            asChild
            size="sm"
            className="h-8 rounded-lg text-xs shrink-0 self-start sm:self-center"
          >
            <Link href="/reconcile">
              {currentClosure
                ? lang === "en"
                  ? "View Close Summary"
                  : "查看月结快照"
                : lang === "en"
                  ? "Close This Month →"
                  : "开始本月月结 →"}
            </Link>
          </Button>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card className="shadow-none py-3 gap-1"><CardContent><p className="text-xs text-muted-foreground">{lang==="en"?"Income":"收入"}</p><p className="font-mono text-xl font-semibold text-emerald-600">{formatMoney(totalIncome,primaryCurrency)}</p></CardContent></Card>
        <Card className="shadow-none py-3 gap-1"><CardContent><p className="text-xs text-muted-foreground">{lang==="en"?"Net spending":"净支出"}</p><p className="font-mono text-xl font-semibold">{formatMoney(netSpending,primaryCurrency)}</p></CardContent></Card>
        <Card className="shadow-none py-3 gap-1"><CardContent><p className="text-xs text-muted-foreground">{lang==="en"?"Net cash flow":"收支结余"}</p><p className={cn("font-mono text-xl font-semibold",totalIncome-netSpending>=0?"text-emerald-600":"text-destructive")}>{formatMoney(cashFlow.balance,primaryCurrency)}</p></CardContent></Card>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline"><Link href="/scan">{lang==="en"?"Record expense":"记支出"}</Link></Button>
        <Button asChild><Link href="/scan?type=income">{lang==="en"?"Record income":"记收入"}</Link></Button>
      </div>

      {/* Predictive Budget Forecast + Safe Daily Spend */}
      {budgets.length > 0 ? (
        <Card className="border-border shadow-none py-4 gap-2">
          <CardHeader className="flex flex-row items-center justify-between pb-0">
            <CardTitle className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              {lang === "en" ? "Budget Forecast & Safe Daily Spend" : "预算预测 · 今天还能花多少"}
            </CardTitle>
            <Link
              href="/settings#budgets"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <SlidersHorizontal className="h-3 w-3" />
              {lang === "en" ? "Edit" : "调整"}
            </Link>
          </CardHeader>
          <CardContent className="space-y-3">
            {totalForecast && <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="text-xs text-muted-foreground">
                  {lang === "en" ? "Daily remaining allowance" : "今天建议额度"}
                </p>
                <p className="font-mono text-2xl font-bold text-emerald-600">
                  {formatMoney(totalForecast.safeDailySpendToday, primaryCurrency)}
                </p>
              </div>
              <div className="text-right text-xs">
                <p className="text-muted-foreground">
                  {lang === "en" ? "Projected month-end: " : "按当前速度月底约："}
                  <span
                    className={cn(
                      "font-mono font-semibold",
                      totalForecast.riskLevel === "high"
                        ? "text-red-600"
                        : totalForecast.riskLevel === "medium"
                          ? "text-amber-600"
                          : "text-foreground"
                    )}
                  >
                    {formatMoney(totalForecast.projectedMonthEnd, primaryCurrency)}
                  </span>
                </p>
                {totalForecast.overBy > 0 && (
                  <p className="text-red-600 font-medium">
                    {lang === "en"
                      ? `May exceed budget by ${formatMoney(totalForecast.overBy, primaryCurrency)}`
                      : `预计超预算 ${formatMoney(totalForecast.overBy, primaryCurrency)}`}
                  </p>
                )}
                {totalForecast.rolloverCarry > 0 && (
                  <p className="text-emerald-600">
                    +{formatMoney(totalForecast.rolloverCarry, primaryCurrency)}{" "}
                    {lang === "en" ? "rolled over" : "上月结转"}
                  </p>
                )}
              </div>
            </div>}
            {totalForecast && (
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-secondary/50 p-3 text-xs">
                <div>
                  <p className="text-muted-foreground">{lang === "en" ? "Expected charges left this month" : "本月预计待扣固定支出"}</p>
                  <p className="font-mono font-semibold">{formatMoney(totalForecast.upcomingReserved, primaryCurrency)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">{lang === "en" ? "After reserving expected charges" : "预留扣款后剩余预算"}</p>
                  <p className={cn("font-mono font-semibold", totalForecast.flexibleRemaining < 0 && "text-destructive")}>{formatMoney(totalForecast.flexibleRemaining, primaryCurrency)}</p>
                </div>
                <p className="col-span-2 text-muted-foreground">{lang === "en" ? "Estimates from recorded spending; not a bank balance." : "根据已有账目估算，并非银行账户余额。"}</p>
              </div>
            )}

            {budgets.map((b) => {
              const spent =
                b.category === "total"
                  ? thisMonthNetSpend
                  : Math.max(0, thisMonthByCategory.get(b.category) ?? 0);
              const limit =
                b.category === "total"
                  ? (totalForecast?.effectiveBudget ?? b.monthly_limit)
                  : convertAmount(
                      b.monthly_limit,
                      b.currency,
                      primaryCurrency,
                      rates
                    );
              const pct = limit > 0 ? (spent / limit) * 100 : 0;
              const over = spent > limit;
              const warn = !over && pct >= 80;
              return (
                <div key={b.id} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">
                      {b.category === "total"
                        ? lang === "en"
                          ? "Total Monthly Budget"
                          : "月度总预算"
                        : t.categories[b.category]}
                    </span>
                    <span
                      className={cn(
                        "font-mono",
                        over
                          ? "text-destructive font-semibold"
                          : "text-muted-foreground"
                      )}
                    >
                      {formatMoney(spent, primaryCurrency)} /{" "}
                      {formatMoney(limit, primaryCurrency)} ({pct.toFixed(0)}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        over
                          ? "bg-red-500"
                          : warn
                            ? "bg-amber-500"
                            : "bg-emerald-500"
                      )}
                      style={{ width: `${Math.min(100,pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : (
        <Card className="shadow-none">
          <CardContent className="flex items-center justify-between gap-3 py-3">
            <div><p className="text-sm font-medium">{lang === "en" ? "Set a monthly budget" : "设置月度预算"}</p><p className="text-xs text-muted-foreground">{lang === "en" ? "Track category limits and daily allowance." : "跟踪分类限额与每日剩余额度。"}</p></div>
            <Button variant="outline" size="sm" asChild><Link href="/settings#budgets">{lang === "en" ? "Set budget" : "设置预算"}</Link></Button>
          </CardContent>
        </Card>
      )}

      {allExpenses.length > 0 && (
        <Card className="shadow-none">
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">{lang === "en" ? "Six-month spending trend" : "近六个月净支出趋势"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {trend.change !== null && (
              <p className="text-xs text-muted-foreground">
                {lang === "en" ? `Days 1–${trend.cutoff} vs last month: ` : `与上月同为 1–${trend.cutoff} 日相比：`}
                <span className={cn("font-semibold",trend.change > 0 ? "text-amber-600" : "text-emerald-600")}>{trend.change > 0 ? "+" : ""}{trend.change}%</span>
              </p>
            )}
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trend.months} margin={{left:0,right:8}}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="month" tickFormatter={v => String(v).slice(5)} fontSize={11} />
                  <YAxis width={50} fontSize={10} />
                  <Tooltip labelFormatter={v => String(v)} formatter={v => formatMoney(Number(v),primaryCurrency)} />
                  <Bar dataKey="net" name={lang === "en" ? "Net spending" : "净支出"} radius={[4,4,0,0]} fill="#6366f1" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="text-xs text-muted-foreground">{lang === "en" ? "Current month is partial; refunds deducted, future entries excluded." : "本月为截至今日的部分月份；已扣减退款，排除未来账目。"}</p>
          </CardContent>
        </Card>
      )}

      {/* In-App Reminders + .ics Calendar Export */}
      {upcomingReminders.length > 0 && (
        <Card className="border-border shadow-none py-3.5 gap-2">
          <CardHeader className="flex flex-row items-center justify-between pb-0">
            <CardTitle className="text-xs font-semibold flex items-center gap-1.5 text-muted-foreground uppercase tracking-wider">
              <Bell className="h-3.5 w-3.5 text-amber-500" />
              {lang === "en" ? "Upcoming Reminders" : "近期提醒（还款 / 订阅 / 保修）"}
            </CardTitle>
            <Button
              size="sm"
              variant="outline"
              onClick={() => downloadIcsReminders(upcomingReminders)}
              className="h-7 gap-1 text-xs"
            >
              <CalendarPlus className="h-3.5 w-3.5" />
              {lang === "en" ? "Export .ics" : "导入手机日历 (.ics)"}
            </Button>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2 pt-1">
            {upcomingReminders.map((r) => (
              <span
                key={r.uid}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary/40 px-2.5 py-1 text-xs"
              >
                <span className="font-mono text-muted-foreground">
                  {r.dateISO.slice(5)}
                </span>
                <span className="font-medium">{r.title}</span>
              </span>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Spending Summary */}
      {allExpenses.length > 0 && (
        <Card className="py-4 gap-2">
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-0">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-sm font-semibold">
                {lang === "en" ? "Spending Summary" : "消费小结"}
              </CardTitle>
              <div className="inline-flex rounded-md border border-border p-0.5 text-[11px] bg-secondary/50">
                <button
                  type="button"
                  onClick={() => setDigestType("weekly")}
                  className={cn(
                    "rounded px-2 py-0.5",
                    digestType === "weekly"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground"
                  )}
                >
                  {lang === "en" ? "Weekly" : "周报"}
                </button>
                <button
                  type="button"
                  onClick={() => setDigestType("monthly")}
                  className={cn(
                    "rounded px-2 py-0.5",
                    digestType === "monthly"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground"
                  )}
                >
                  {lang === "en" ? "Monthly" : "月报"}
                </button>
              </div>
            </div>

            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleGenerateDigest()}
              disabled={generatingDigest || !isOnline}
              className="h-7 gap-1 rounded-full text-xs"
            >
              {generatingDigest && <Loader2 className="h-3 w-3 animate-spin" />}
              {latestDigest
                ? lang === "en"
                  ? "Refresh"
                  : "刷新"
                : lang === "en"
                  ? "Generate"
                  : "生成小结"}
            </Button>
          </CardHeader>
          <CardContent className="text-xs leading-relaxed text-foreground/90">
            {digestError ? (
              <p className="text-destructive">{digestError}</p>
            ) : latestDigest ? (
              <p>{latestDigest.insight_text}</p>
            ) : (
              <p className="text-muted-foreground">
                {lang === "en"
                  ? "Click Generate to summarize recent spending changes and notable expenses."
                  : "点击「生成小结」，根据本地账单汇总近期变化与大额消费提醒。"}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {expenses.length === 0 ? (
        <Card className="border-border shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <h2 className="text-base font-semibold">{t.dashboard.emptyTitle}</h2>
            <p className="max-w-xs text-xs text-muted-foreground">
              {t.dashboard.emptyDesc}
            </p>
            <div className="flex flex-wrap justify-center gap-2 mt-2">
              <Button asChild className="gap-1.5">
                <Link href="/scan">
                  <ScanLine className="h-4 w-4" />
                  {t.dashboard.scanNow}
                </Link>
              </Button>
              <Button variant="outline" asChild>
                <Link href="/reconcile">
                  {lang === "en" ? "Import Alipay/WeChat CSV" : "导入支付宝/微信账单"}
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card className="border-border shadow-none py-4 gap-1 border-t-2 border-t-indigo-500">
              <CardHeader className="pb-1">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {t.dashboard.receiptCount}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold font-mono tracking-tight">
                  {expenses.length}
                </p>
              </CardContent>
            </Card>

            <Card className="border-border shadow-none py-4 gap-1 border-t-2 border-t-emerald-500">
              <CardHeader className="pb-1">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {t.dashboard.avgPerReceipt}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold font-mono tracking-tight">
                  {formatMoney(avgAmount, primaryCurrency)}
                </p>
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card className="border-border shadow-none">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold">
                  {t.dashboard.categoryBreakdown}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={categoryData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={52}
                        outerRadius={80}
                        paddingAngle={2}
                        stroke="none"
                      >
                        {categoryData.map((entry) => (
                          <Cell
                            key={entry.key}
                            fill={CATEGORY_COLORS[entry.key]}
                          />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(val) =>
                          formatMoney(Number(val), primaryCurrency)
                        }
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                  {categoryData.map((entry) => {
                    const pct =
                      netSpending > 0
                        ? ((entry.value / netSpending) * 100).toFixed(0)
                        : "0";
                    return (
                      <div
                        key={entry.key}
                        className="flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-1.5 truncate">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: CATEGORY_COLORS[entry.key],
                            }}
                          />
                          <span className="truncate">{entry.name}</span>
                        </div>
                        <span className="font-mono text-muted-foreground">
                          {pct}%
                        </span>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            <Card className="border-border shadow-none">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold">
                  {t.dashboard.dailyTrend}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={dailyData}
                      margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="#e4e4e7"
                      />
                      <XAxis
                        dataKey="date"
                        tick={{ fontSize: 11, fill: "#71717a" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: "#71717a" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        formatter={(val, name) => [
                          formatMoney(Number(val), primaryCurrency),
                          t.categories[name as ExpenseCategory] ?? String(name),
                        ]}
                      />
                      {activeCategories.map((cat, idx) => (
                        <Bar
                          key={cat}
                          dataKey={cat}
                          stackId="spend"
                          fill={CATEGORY_COLORS[cat]}
                          radius={
                            idx === activeCategories.length - 1
                              ? [4, 4, 0, 0]
                              : [0, 0, 0, 0]
                          }
                          maxBarSize={32}
                        />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card className="border-border shadow-none">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-semibold">
                {t.dashboard.recentExpenses}
              </CardTitle>
              <Link
                href="/expenses"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                {t.dashboard.viewAll}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </CardHeader>
            <CardContent className="divide-y divide-border p-0">
              {expenses.slice(0, 5).map((e) => (
                <Link
                  key={e.id}
                  href="/expenses"
                  className="flex items-center justify-between px-6 py-3 hover:bg-secondary/50 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {e.merchant_name}
                      </span>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[11px]",
                          CATEGORY_BADGE_STYLES[e.category]
                        )}
                      >
                        {e.type==="income" ? incomeCategoryLabel(e.category_id,incomeCategories,lang) : t.categories[e.category]}
                      </Badge>
                    </div>
                    <p className="text-xs font-mono text-muted-foreground mt-0.5">
                      {e.transaction_date}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "font-mono text-sm font-semibold shrink-0",
                      e.type === "income" || e.type === "refund"
                        ? "text-emerald-600"
                        : ""
                    )}
                  >
                    {e.type === "income" || e.type === "refund" ? "+" : ""}
                    {formatMoney(e.total_amount, e.currency)}
                  </span>
                </Link>
              ))}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function getStartDateForPeriod(period: Period): string | undefined {
  if (period === "all") return undefined;
  const now = new Date();
  if (period === "month") {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  }
  const past = new Date(now.getTime() - 29 * 86400000);
  return past.toISOString().slice(0, 10);
}
