"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ScanLine,
  ArrowRight,
  Sparkles,
  Loader2,
  SlidersHorizontal,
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
import { convertAmount } from "@/lib/exchange-rates";
import {
  CATEGORY_BADGE_STYLES,
  CATEGORY_COLORS,
  formatMoney,
  type ExpenseCategory,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";
import { cn } from "@/lib/utils";

type Period = "month" | "30d" | "all";

export default function DashboardPage() {
  const { t, lang } = useI18n();
  const { primaryCurrency, rates, isOnline } = useLocalApp();

  const [period, setPeriod] = useState<Period>("month");
  const [digestType, setDigestType] = useState<"weekly" | "monthly">("weekly");
  const [generatingDigest, setGeneratingDigest] = useState(false);
  const [digestError, setDigestError] = useState<string | null>(null);

  // Instant 0ms Local-first reactive queries via Dexie
  const allExpenses =
    useLiveQuery(
      () =>
        db.expenses
          .orderBy("transaction_date")
          .reverse()
          .filter((e) => !e.is_deleted)
          .toArray(),
      []
    ) ?? [];

  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? [];
  const reports =
    useLiveQuery(() => db.reports.orderBy("created_at").reverse().toArray(), []) ??
    [];

  const startDate = useMemo(() => getStartDateForPeriod(period), [period]);

  const expenses = useMemo(() => {
    if (!startDate) return allExpenses;
    return allExpenses.filter((e) => e.transaction_date >= startDate);
  }, [allExpenses, startDate]);

  // Convert every expense to primaryCurrency for unified dashboard totals
  const convertedTotal = useMemo(
    () =>
      expenses.reduce(
        (sum, e) =>
          sum + convertAmount(e.total_amount, e.currency, primaryCurrency, rates),
        0
      ),
    [expenses, primaryCurrency, rates]
  );

  const avgAmount = expenses.length > 0 ? convertedTotal / expenses.length : 0;

  // This month's converted spend (always used for Monthly Budgets)
  const thisMonthStart = getStartDateForPeriod("month")!;
  const thisMonthExpenses = useMemo(
    () => allExpenses.filter((e) => e.transaction_date >= thisMonthStart),
    [allExpenses, thisMonthStart]
  );
  const thisMonthTotal = useMemo(
    () =>
      thisMonthExpenses.reduce(
        (sum, e) =>
          sum + convertAmount(e.total_amount, e.currency, primaryCurrency, rates),
        0
      ),
    [thisMonthExpenses, primaryCurrency, rates]
  );

  const thisMonthByCategory = useMemo(() => {
    const map = new Map<ExpenseCategory, number>();
    for (const e of thisMonthExpenses) {
      const val = convertAmount(
        e.total_amount,
        e.currency,
        primaryCurrency,
        rates
      );
      map.set(e.category, (map.get(e.category) ?? 0) + val);
    }
    return map;
  }, [thisMonthExpenses, primaryCurrency, rates]);

  const categoryData = useMemo(() => {
    const map = new Map<ExpenseCategory, number>();
    for (const e of expenses) {
      const val = convertAmount(
        e.total_amount,
        e.currency,
        primaryCurrency,
        rates
      );
      map.set(e.category, (map.get(e.category) ?? 0) + val);
    }
    return Array.from(map.entries())
      .map(([cat, value]) => ({
        key: cat,
        name: t.categories[cat],
        value: Number(value.toFixed(2)),
      }))
      .sort((a, b) => b.value - a.value);
  }, [expenses, primaryCurrency, rates, t.categories]);

  const dailyData = useMemo(() => {
    const map = new Map<string, Record<string, number | string>>();
    for (const e of expenses) {
      const day = e.transaction_date;
      const entry = map.get(day) ?? { date: day.slice(5) };
      const val = convertAmount(
        e.total_amount,
        e.currency,
        primaryCurrency,
        rates
      );
      entry[e.category] = Number(
        ((Number(entry[e.category]) || 0) + val).toFixed(2)
      );
      map.set(day, entry);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([, row]) => row);
  }, [expenses, primaryCurrency, rates]);

  const activeCategories = useMemo(
    () => categoryData.map((c) => c.key),
    [categoryData]
  );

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
      const now = new Date();
      const curStart = new Date(now.getTime() - (days - 1) * 86400000)
        .toISOString()
        .slice(0, 10);
      const prevStart = new Date(now.getTime() - (days * 2 - 1) * 86400000)
        .toISOString()
        .slice(0, 10);

      const curRows = allExpenses.filter((e) => e.transaction_date >= curStart);
      const prevRows = allExpenses.filter(
        (e) => e.transaction_date >= prevStart && e.transaction_date < curStart
      );

      const sumConv = (arr: typeof allExpenses) =>
        Number(
          arr
            .reduce(
              (s, e) =>
                s +
                convertAmount(
                  e.total_amount,
                  e.currency,
                  primaryCurrency,
                  rates
                ),
              0
            )
            .toFixed(2)
        );

      const curTotal = sumConv(curRows);
      const prevTotal = sumConv(prevRows);
      const deltaPct =
        prevTotal > 0
          ? Number((((curTotal - prevTotal) / prevTotal) * 100).toFixed(1))
          : null;

      const merchantCount = new Map<string, number>();
      let largest = curRows[0] ?? null;
      for (const e of curRows) {
        merchantCount.set(
          e.merchant_name,
          (merchantCount.get(e.merchant_name) ?? 0) + 1
        );
        if (
          !largest ||
          convertAmount(e.total_amount, e.currency, primaryCurrency, rates) >
            convertAmount(
              largest.total_amount,
              largest.currency,
              primaryCurrency,
              rates
            )
        ) {
          largest = e;
        }
      }

      const topMerchant = Array.from(merchantCount.entries()).sort(
        (a, b) => b[1] - a[1]
      )[0];

      const summary = {
        currency: primaryCurrency,
        periodDays: days,
        currentTotal: curTotal,
        previousTotal: prevTotal,
        deltaPercent: deltaPct,
        transactionCount: curRows.length,
        topCategory: categoryData[0] ?? null,
        mostFrequentMerchant: topMerchant
          ? { name: topMerchant[0], visits: topMerchant[1] }
          : null,
        largestExpense: largest
          ? {
              merchant: largest.merchant_name,
              date: largest.transaction_date,
              amount: convertAmount(
                largest.total_amount,
                largest.currency,
                primaryCurrency,
                rates
              ),
            }
          : null,
      };

      const res = await fetch("/api/ai/digest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ summary, lang, periodType: digestType }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Digest failed");
      }

      await db.reports.put({
        id: `${digestType}-${new Date().toISOString().slice(0, 10)}`,
        period_type: digestType,
        period_label:
          digestType === "monthly"
            ? lang === "en"
              ? "Last 30 Days"
              : "近 30 天"
            : lang === "en"
              ? "Last 7 Days"
              : "近 7 天",
        summary_json: JSON.stringify(summary),
        insight_text: json.insight,
        created_at: new Date().toISOString(),
      });
    } catch (err) {
      setDigestError(err instanceof Error ? err.message : "Failed");
    } finally {
      setGeneratingDigest(false);
    }
  };

  const periods: { id: Period; label: string }[] = [
    { id: "month", label: t.dashboard.periodMonth },
    { id: "30d", label: t.dashboard.period30d },
    { id: "all", label: t.dashboard.periodAll },
  ];

  return (
    <div className="space-y-6">
      {/* Header + Period Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {t.dashboard.title}
          </h1>
          <p className="text-xs text-muted-foreground">
            {lang === "en"
              ? `Unified in ${primaryCurrency} · Local-first instant`
              : `已按实时汇率折算为 ${primaryCurrency} · 本地秒开`}
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-border p-0.5 bg-secondary/50 self-start">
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

      {/* V2 Budget Progress Bars */}
      {budgets.length > 0 && (
        <Card className="border-border shadow-none py-4 gap-3">
          <CardHeader className="flex flex-row items-center justify-between pb-0">
            <CardTitle className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              {lang === "en" ? "Monthly Budgets" : "本月预算进度"}
            </CardTitle>
            <Link
              href="/settings"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <SlidersHorizontal className="h-3 w-3" />
              {lang === "en" ? "Edit" : "调整"}
            </Link>
          </CardHeader>
          <CardContent className="space-y-3">
            {budgets.map((b) => {
              const spent =
                b.category === "total"
                  ? thisMonthTotal
                  : thisMonthByCategory.get(b.category) ?? 0;
              const limit = convertAmount(
                b.monthly_limit,
                b.currency,
                primaryCurrency,
                rates
              );
              const pct = limit > 0 ? Math.min(100, (spent / limit) * 100) : 0;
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
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* V3 AI Digest Card */}
      {allExpenses.length > 0 && (
        <Card className="border-border shadow-none py-4 gap-2 bg-secondary/20">
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-indigo-500" />
              <CardTitle className="text-sm font-semibold">
                {lang === "en" ? "AI Spending Digest" : "AI 消费洞察"}
              </CardTitle>
              <div className="inline-flex rounded-md border border-border p-0.5 text-[11px] bg-background">
                <button
                  type="button"
                  onClick={() => setDigestType("weekly")}
                  className={cn(
                    "rounded px-2 py-0.5",
                    digestType === "weekly"
                      ? "bg-primary text-primary-foreground"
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
                      ? "bg-primary text-primary-foreground"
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
              className="h-7 gap-1 text-xs"
            >
              {generatingDigest && <Loader2 className="h-3 w-3 animate-spin" />}
              {latestDigest
                ? lang === "en"
                  ? "Refresh"
                  : "刷新洞察"
                : lang === "en"
                  ? "Generate"
                  : "生成洞察"}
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
                  ? "Click Generate to get a concise 2–3 sentence AI summary of your spending trends."
                  : "点击「生成洞察」，AI 将基于你的本地精确账单自动提炼环比变化、高频商家与异常支出提醒。"}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {expenses.length === 0 ? (
        <Card className="border-border shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <h2 className="text-base font-semibold">
              {t.dashboard.emptyTitle}
            </h2>
            <p className="max-w-xs text-xs text-muted-foreground">
              {t.dashboard.emptyDesc}
            </p>
            <Button asChild className="mt-2 gap-1.5">
              <Link href="/scan">
                <ScanLine className="h-4 w-4" />
                {t.dashboard.scanNow}
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card className="border-border shadow-none py-4 gap-1 border-t-2 border-t-orange-500">
              <CardHeader className="pb-1">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {t.dashboard.totalSpend}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold font-mono tracking-tight">
                  {formatMoney(convertedTotal, primaryCurrency)}
                </p>
              </CardContent>
            </Card>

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

          {/* Colorful Charts */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Category Donut Chart */}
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
                        contentStyle={{
                          borderRadius: 8,
                          border: "1px solid #e4e4e7",
                          fontSize: 12,
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                  {categoryData.map((entry) => {
                    const pct =
                      convertedTotal > 0
                        ? ((entry.value / convertedTotal) * 100).toFixed(0)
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

            {/* Daily Stacked Bar Chart */}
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
                        contentStyle={{
                          borderRadius: 8,
                          border: "1px solid #e4e4e7",
                          fontSize: 12,
                        }}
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

          {/* Recent Expenses */}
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
                        {t.categories[e.category]}
                      </Badge>
                    </div>
                    <p className="text-xs font-mono text-muted-foreground mt-0.5">
                      {e.transaction_date}
                    </p>
                  </div>
                  <span className="font-mono text-sm font-semibold shrink-0">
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
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    return `${y}-${m}-01`;
  }
  const past = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
  const y = past.getFullYear();
  const m = String(past.getMonth() + 1).padStart(2, "0");
  const d = String(past.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
