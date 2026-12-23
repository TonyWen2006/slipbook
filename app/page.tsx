"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Camera,
  HardDrive,
  PieChart,
  ArrowRight,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SlipbookLogo } from "@/components/brand/SlipbookLogo";
import { db } from "@/lib/db/dexie";
import { seedSampleExpenses } from "@/lib/sample-data";
import { useI18n } from "@/lib/i18n";

const WELCOMED_KEY = "slipbook_welcomed_v1";

export default function WelcomePage() {
  const router = useRouter();
  const { lang, toggleLang } = useI18n();
  const [checking, setChecking] = useState(true);
  const [seeding, setSeeding] = useState(false);

  useEffect(() => {
    const checkReturning = async () => {
      try {
        const welcomed = localStorage.getItem(WELCOMED_KEY) === "1";
        const count = await db.expenses.count();
        if (welcomed || count > 0) {
          router.replace("/dashboard");
          return;
        }
      } catch {
        // stay on welcome
      } finally {
        setChecking(false);
      }
    };
    void checkReturning();
  }, [router]);

  const handleStartBlank = () => {
    localStorage.setItem(WELCOMED_KEY, "1");
    router.push("/dashboard");
  };

  const handleStartWithSamples = async () => {
    setSeeding(true);
    try {
      await seedSampleExpenses();
      localStorage.setItem(WELCOMED_KEY, "1");
      router.push("/dashboard");
    } finally {
      setSeeding(false);
    }
  };

  if (checking) {
    return <div className="min-h-screen bg-background" />;
  }

  const highlights = [
    {
      icon: Camera,
      title: lang === "en" ? "Snap or Upload" : "拍小票 / 传截图",
      desc:
        lang === "en"
          ? "Read paper receipts or multi-row Octopus / Alipay screenshots in seconds."
          : "支持单张纸质小票，也支持八达通、支付宝等长账单截图一次批量录入。",
    },
    {
      icon: HardDrive,
      title: lang === "en" ? "Private & Local First" : "免登录，数据存在你本地",
      desc:
        lang === "en"
          ? "Works offline right away with no sign-up. Optional cloud sync only when you want it."
          : "无需注册账号，所有记录默认只保存在你的设备浏览器中，断网也能记账。",
    },
    {
      icon: PieChart,
      title: lang === "en" ? "Clear Spending Overview" : "一眼看清钱花在哪",
      desc:
        lang === "en"
          ? "Multi-currency totals, category breakdown, and plain-language expense lookup."
          : "自动汇总多币种支出、分类占比、预算进度，并支持直接用中文提问查账。",
    },
  ];

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <header className="mx-auto flex h-16 w-full max-w-4xl items-center justify-between px-5">
        <div className="flex items-center gap-2.5 font-semibold tracking-tight">
          <SlipbookLogo size="md" />
          <span>Slipbook</span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={toggleLang}
          className="h-8 rounded-full px-3 text-xs text-muted-foreground"
        >
          {lang === "en" ? "中文" : "EN"}
        </Button>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-5 py-10 space-y-10">
        <div className="space-y-4 text-center">
          <div className="inline-flex justify-center">
            <SlipbookLogo size="lg" />
          </div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
            {lang === "en"
              ? "Your quiet, local-first receipt ledger."
              : "拍一张小票，清清楚楚记好每一笔账。"}
          </h1>
          <p className="mx-auto max-w-lg text-sm sm:text-base text-muted-foreground leading-relaxed">
            {lang === "en"
              ? "Slipbook turns receipts and payment screenshots into a clean expense book stored right on your device — no account required."
              : "Slipbook 是免登录的本地票据账本：打开就能用，数据只留在你的设备里，随时拍小票、导账单、查支出。"}
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-3">
            <Button
              size="lg"
              onClick={handleStartBlank}
              className="w-full sm:w-auto h-11 rounded-xl px-6 gap-2 text-sm"
            >
              {lang === "en" ? "Start Using Slipbook" : "直接开始记账"}
              <ArrowRight className="h-4 w-4" />
            </Button>
            <Button
              size="lg"
              variant="outline"
              onClick={() => void handleStartWithSamples()}
              disabled={seeding}
              className="w-full sm:w-auto h-11 rounded-xl px-6 gap-2 text-sm"
            >
              {seeding && <Loader2 className="h-4 w-4 animate-spin" />}
              {lang === "en" ? "Try with Sample Data" : "先加载示例账单体验"}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {highlights.map((item) => {
            const Icon = item.icon;
            return (
              <Card key={item.title} className="py-5">
                <CardContent className="space-y-2.5">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-secondary text-foreground">
                    <Icon className="h-4 w-4" />
                  </span>
                  <h2 className="text-sm font-semibold">{item.title}</h2>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {item.desc}
                  </p>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </main>
    </div>
  );
}
