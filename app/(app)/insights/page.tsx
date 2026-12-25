"use client";

import React, { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Search,
  TrendingUp,
  Repeat,
  ShieldCheck,
  CalendarClock,
} from "lucide-react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { db } from "@/lib/db/dexie";
import { localDateISO } from "@/lib/spending-trends";
import { detectSubscriptions, upcomingSubscriptions } from "@/lib/subscriptions";
import { warrantyExpiry } from "@/lib/reminders";
import { convertAmount } from "@/lib/exchange-rates";
import {
  CATEGORY_BADGE_STYLES,
  formatMoney,
} from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";
import { cn } from "@/lib/utils";

type InsightTab = "prices" | "subscriptions" | "warranty";

const EMPTY_QUERY_ROWS: never[] = [];

export default function InsightsPage() {
  const { lang } = useI18n();
  const { primaryCurrency, rates, activeLedgerId, userId } = useLocalApp();

  const [tab, setTab] = useState<InsightTab>("prices");
  const [itemQuery, setItemQuery] = useState("");
  const [now] = useState(() => Date.now());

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
    ) ?? EMPTY_QUERY_ROWS;

  // 1. Item-level Price Tracker data
  const allLineItems = useMemo(() => {
    const flat: Array<{
      itemName: string;
      unitPrice: number;
      totalPrice: number;
      quantity: number;
      currency: string;
      merchant: string;
      date: string;
    }> = [];

    for (const e of allExpenses) {
      for (const it of e.items) {
        flat.push({
          itemName: it.name,
          unitPrice: it.unit_price || it.total_price / (it.quantity || 1),
          totalPrice: it.total_price,
          quantity: it.quantity,
          currency: e.currency,
          merchant: e.merchant_name,
          date: e.transaction_date,
        });
      }
    }
    return flat;
  }, [allExpenses]);

  const topItemNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of allLineItems) {
      const k = it.itemName.trim();
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name]) => name);
  }, [allLineItems]);

  const matchedItems = useMemo(() => {
    const kw = itemQuery.trim().toLowerCase();
    const list = kw
      ? allLineItems.filter((it) => it.itemName.toLowerCase().includes(kw))
      : allLineItems.slice(0, 20);
    return list.sort((a, b) => a.date.localeCompare(b.date));
  }, [allLineItems, itemQuery]);

  const priceStats = useMemo(() => {
    if (matchedItems.length === 0) return null;
    const prices = matchedItems.map((i) =>
      convertAmount(i.unitPrice, i.currency, primaryCurrency, rates)
    );
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const avg = prices.reduce((s, p) => s + p, 0) / prices.length;
    return { min, max, avg };
  }, [matchedItems, primaryCurrency, rates]);

  // 2. Recurring Subscriptions
  const today = localDateISO(new Date(now));
  const subscriptions = useMemo(
    () => detectSubscriptions(allExpenses, today),
    [allExpenses, today]
  );

  const monthlyFixedCost = useMemo(
    () =>
      upcomingSubscriptions(subscriptions, today).reduce((sum, s) => {
        const monthly =
          s.cadence === "yearly" ? s.average_amount / 12 : s.average_amount;
        return (
          sum + convertAmount(monthly, s.currency, primaryCurrency, rates)
        );
      }, 0),
    [subscriptions, primaryCurrency, rates, today]
  );

  // 3. Warranty Vault
  const warrantyExpenses = useMemo(
    () => allExpenses.filter((e) => e.is_warranty),
    [allExpenses]
  );

  const tabs: { id: InsightTab; label: string; icon: React.ElementType }[] = [
    {
      id: "prices",
      label: lang === "en" ? "Price Tracker" : "单品价格追踪",
      icon: TrendingUp,
    },
    {
      id: "subscriptions",
      label: lang === "en" ? "Subscriptions" : "周期订阅",
      icon: Repeat,
    },
    {
      id: "warranty",
      label: lang === "en" ? "Warranty Vault" : "保修凭证库",
      icon: ShieldCheck,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {lang === "en" ? "Insights & Archives" : "深度洞察与归档"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {lang === "en"
            ? "Track item price history, recurring subscriptions, and warranty proofs."
            : "单品历史单价曲线、周期性订阅预告与耐用品保修凭证归档。"}
        </p>
      </div>

      {/* Tab Switcher */}
      <div className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-secondary/40 p-1">
        {tabs.map((tb) => {
          const Icon = tb.icon;
          return (
            <button
              key={tb.id}
              type="button"
              onClick={() => setTab(tb.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                tab === tb.id
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {tb.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Item Price Tracker */}
      {tab === "prices" && (
        <div className="space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={itemQuery}
              onChange={(e) => setItemQuery(e.target.value)}
              placeholder={
                lang === "en"
                  ? "Search any item (e.g. Milk, Coffee, Coke)..."
                  : "搜索任意单品名称（例如：牛奶、咖啡、可乐）..."
              }
              className="pl-9"
            />
          </div>

          {topItemNames.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {topItemNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setItemQuery(name)}
                  className="rounded-full border border-border bg-secondary/50 px-2.5 py-0.5 text-xs hover:bg-secondary"
                >
                  {name}
                </button>
              ))}
            </div>
          )}

          {matchedItems.length === 0 ? (
            <Card className="border-border shadow-none">
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                {lang === "en"
                  ? "No line items found yet. Scan itemized paper receipts to unlock price tracking."
                  : "暂无匹配的商品明细。扫描带商品明细的小票后即可自动追踪历史单价变化。"}
              </CardContent>
            </Card>
          ) : (
            <>
              {priceStats && itemQuery.trim() && (
                <div className="grid grid-cols-3 gap-3">
                  <Card className="border-border shadow-none py-3 gap-0.5">
                    <CardHeader className="pb-0">
                      <CardTitle className="text-[11px] text-muted-foreground">
                        {lang === "en" ? "Lowest" : "历史最低"}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="font-mono text-base font-bold text-emerald-600">
                      {formatMoney(priceStats.min, primaryCurrency)}
                    </CardContent>
                  </Card>
                  <Card className="border-border shadow-none py-3 gap-0.5">
                    <CardHeader className="pb-0">
                      <CardTitle className="text-[11px] text-muted-foreground">
                        {lang === "en" ? "Average" : "平均单价"}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="font-mono text-base font-bold">
                      {formatMoney(priceStats.avg, primaryCurrency)}
                    </CardContent>
                  </Card>
                  <Card className="border-border shadow-none py-3 gap-0.5">
                    <CardHeader className="pb-0">
                      <CardTitle className="text-[11px] text-muted-foreground">
                        {lang === "en" ? "Highest" : "历史最高"}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="font-mono text-base font-bold text-orange-600">
                      {formatMoney(priceStats.max, primaryCurrency)}
                    </CardContent>
                  </Card>
                </div>
              )}

              {matchedItems.length >= 2 && itemQuery.trim() && (
                <Card className="border-border shadow-none">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">
                      {lang === "en" ? "Unit Price Trend" : "单价变化曲线"}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart
                          data={matchedItems.map((it) => ({
                            date: it.date.slice(5),
                            price: convertAmount(
                              it.unitPrice,
                              it.currency,
                              primaryCurrency,
                              rates
                            ),
                          }))}
                        >
                          <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                          <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                          <YAxis tick={{ fontSize: 11 }} />
                          <Tooltip
                            formatter={(v) =>
                              formatMoney(Number(v), primaryCurrency)
                            }
                          />
                          <Line
                            type="monotone"
                            dataKey="price"
                            stroke="#6366f1"
                            strokeWidth={2}
                            dot={{ r: 4, fill: "#6366f1" }}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>
              )}

              <div className="divide-y divide-border rounded-xl border border-border bg-card">
                {[...matchedItems].reverse().map((it, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between px-4 py-3 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-medium truncate">{it.itemName}</p>
                      <p className="text-xs text-muted-foreground">
                        {it.merchant} ·{" "}
                        <span className="font-mono">{it.date}</span> · x
                        {it.quantity}
                      </p>
                    </div>
                    <span className="font-mono font-semibold shrink-0">
                      {formatMoney(it.unitPrice, it.currency)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: Recurring Subscriptions */}
      {tab === "subscriptions" && (
        <div className="space-y-4">
          <Card className="border-border shadow-none py-4 gap-1 border-t-2 border-t-indigo-500">
            <CardHeader className="pb-0">
              <CardTitle className="text-xs text-muted-foreground">
                {lang === "en"
                  ? "Estimated Monthly Fixed Cost"
                  : "预计每月固定订阅支出"}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-bold font-mono">
                {formatMoney(monthlyFixedCost, primaryCurrency)}
              </p>
              <p className="text-xs text-muted-foreground">{lang === "en" ? "Excludes past-due, unverified renewals; yearly charges averaged over 12 months." : "不含已过预计日期且尚未核实的扣款；年付按十二个月平均。"}</p>
            </CardContent>
          </Card>

          {subscriptions.length === 0 ? (
            <Card className="border-border shadow-none">
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                {lang === "en"
                  ? "No recurring subscriptions detected yet. Toggle 'Recurring' on any expense or log 2+ monthly payments."
                  : "暂未识别到周期性订阅。连续记录 2 个月同商家相近金额消费，或在账单详情勾选「周期订阅」即可自动预告。"}
              </CardContent>
            </Card>
          ) : (
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              {subscriptions.map((sub) => (
                <div
                  key={sub.id}
                  className="flex items-center justify-between gap-4 px-4 py-3.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">
                        {sub.merchant_name}
                      </span>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[11px]",
                          CATEGORY_BADGE_STYLES[sub.category]
                        )}
                      >
                        {sub.cadence === "yearly"
                          ? lang === "en"
                            ? "Yearly"
                            : "年付"
                          : lang === "en"
                            ? "Monthly"
                            : "月付"}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                      <span>{sub.manual ? (lang === "en" ? "Marked recurring" : "手动标记") : (lang === "en" ? `Detected · ${sub.occurrences} payments` : `自动识别 · ${sub.occurrences} 次扣款`)}</span>
                      {sub.next_expected_date < today && <Badge variant="outline" className="text-amber-600">{lang === "en" ? "Past due · unverified" : "已过预计日期 · 待核实"}</Badge>}
                    </div>
                    <p className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <CalendarClock className="h-3.5 w-3.5" />
                      {lang === "en" ? "Next expected: " : "预计下次扣款："}
                      <span className="font-mono text-foreground">
                        {sub.next_expected_date}
                      </span>
                    </p>
                  </div>

                  <span className="font-mono text-sm font-semibold">
                    {formatMoney(sub.average_amount, sub.currency)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Warranty Vault */}
      {tab === "warranty" && (
        <div className="space-y-4">
          {warrantyExpenses.length === 0 ? (
            <Card className="border-border shadow-none">
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                {lang === "en"
                  ? "No warranty receipts archived yet. Electronics and appliances are flagged automatically, or toggle 'Warranty Proof' on any expense."
                  : "暂无保修凭证归档。识别电子产品或家电小票时会自动标记，你也可以在任意账单中手动勾选「保修凭证」。"}
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {warrantyExpenses.map((exp) => {
                const months = exp.warranty_months;
                const expiry = warrantyExpiry(exp);
                const daysLeft = expiry ? Math.round((Date.parse(expiry) - Date.parse(today)) / 86400000) : undefined;
                const active = daysLeft !== undefined && daysLeft >= 0;

                return (
                  <Card
                    key={exp.id}
                    className="border-border shadow-none py-4 gap-2"
                  >
                    <CardHeader className="flex flex-row items-start justify-between gap-2 pb-0">
                      <div>
                        <CardTitle className="text-sm font-semibold">
                          {exp.merchant_name}
                        </CardTitle>
                        <p className="text-xs font-mono text-muted-foreground mt-0.5">
                          {lang === "en" ? "Purchased: " : "购买日期："}
                          {exp.transaction_date}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[11px]",
                          active
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                            : "border-border text-muted-foreground"
                        )}
                      >
                        {daysLeft === undefined
                          ? lang === "en" ? "Unknown expiry" : "到期日未知"
                          : active
                          ? lang === "en"
                            ? `${daysLeft}d left`
                            : `剩 ${daysLeft} 天`
                          : lang === "en"
                            ? "Expired"
                            : "已过保"}
                      </Badge>
                    </CardHeader>
                    <CardContent className="flex items-center justify-between text-xs pt-1">
                      <span className="text-muted-foreground">
                        {expiry ? `${months} ${lang === "en" ? "months warranty" : "个月保修"}` : lang === "en" ? "Warranty period not recorded" : "保修期限未填写"}
                      </span>
                      <span className="font-mono font-semibold text-sm">
                        {formatMoney(exp.total_amount, exp.currency)}
                      </span>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
