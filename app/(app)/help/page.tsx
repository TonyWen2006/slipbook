"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BookOpen,
  FileSpreadsheet,
  CheckCircle2,
  HardDrive,
  Smartphone,
  HelpCircle,
  RotateCcw,
  Eye,
  Share2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  GLOSSARY_TERMS,
  logOnboardEvent,
  replayOnboarding,
} from "@/lib/onboarding";
import { seedSampleExpenses } from "@/lib/sample-data";
import { useI18n } from "@/lib/i18n";

export default function HelpPage() {
  const { lang } = useI18n();
  const router = useRouter();

  useEffect(() => {
    logOnboardEvent("help_open", { section: "index" });
  }, []);

  const handleReplay = () => {
    replayOnboarding();
    router.push("/scan");
  };

  const handleEnterSandbox = async () => {
    await seedSampleExpenses();
    router.push("/dashboard");
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {lang === "en" ? "Help & 3-Minute Guide" : "帮助中心 · 3 分钟上手"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {lang === "en"
            ? "Everything you need to snap receipts, import statements, close each month, and keep your data safe."
            : "不讲术语、不绕弯子：从拍第一张小票到月底 3 分钟对完账，随时回来查。"}
        </p>
      </div>

      {/* Card 1: 3-Minute Quickstart + Replay / Sandbox */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <BookOpen className="h-4 w-4" />
            {lang === "en" ? "1. 3-Minute Quickstart" : "1. 3 分钟上手路径"}
          </CardTitle>
          <CardDescription>
            {lang === "en"
              ? "Slipbook works best in three tiny habits — no need to learn everything on day one."
              : "不需要第一天学会所有功能，养成三个小动作就够了："}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ol className="list-decimal pl-5 space-y-1.5 text-muted-foreground">
            <li>
              <strong className="text-foreground">
                {lang === "en" ? "Daily: " : "平时消费："}
              </strong>
              {lang === "en"
                ? "Snap a receipt, share a screenshot/PDF directly into Slipbook, or type 'Lunch 45'. High-confidence scans confirm in 1 tap; unclear ones wait in your Review Inbox."
                : "顺手拍小票、从相册把截图/PDF 直接分享给 Slipbook，或说一句「午饭 45」。识别清晰的 1 秒确认，拿不准的先进「待确认箱」。"}
            </li>
            <li>
              <strong className="text-foreground">
                {lang === "en" ? "Month-end: " : "月底 1 号："}
              </strong>
              {lang === "en"
                ? "Drop your Alipay/WeChat CSV or bank PDF eStatement into Monthly Close. Fix only exceptions and see which expenses lack proof."
                : "把支付宝/微信 CSV 或香港银行 PDF 月结单拖进「月结对账」，只处理缺票与差额，确认关账。"}
            </li>
            <li>
              <strong className="text-foreground">
                {lang === "en" ? "Keep Safe: " : "数据防丢："}
              </strong>
              {lang === "en"
                ? "Add Slipbook to your iPhone Home Screen and download a Full ZIP Backup (bills + original receipt images) once a month."
                : "把网页添加到手机主屏幕，每月在设置里点一次「导出全量备份包 (ZIP 含原图)」。"}
            </li>
          </ol>

          <div className="flex flex-wrap gap-2 pt-2">
            <Button size="sm" onClick={handleReplay} className="h-8 gap-1.5 text-xs">
              <RotateCcw className="h-3.5 w-3.5" />
              {lang === "en" ? "Replay Guided First Scan" : "重播拍照带练"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleEnterSandbox()}
              className="h-8 gap-1.5 text-xs"
            >
              <Eye className="h-3.5 w-3.5" />
              {lang === "en" ? "Open Sandbox Demo" : "进入沙盒看示例"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Card 2: How to Export Statements */}
      <Card id="export" className="border-border shadow-none scroll-mt-20">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4" />
            {lang === "en"
              ? "2. How to Export Statements (Alipay / WeChat / HK Banks)"
              : "2. 怎么导出各平台账单（新手最常卡在这里）"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-xs text-muted-foreground leading-relaxed">
          <div className="rounded-xl border border-border p-3 space-y-1">
            <p className="font-semibold text-foreground">
              {lang === "en" ? "Alipay (CSV)" : "支付宝（CSV，自动防乱码）"}
            </p>
            <p>
              {lang === "en"
                ? "Alipay App → Me → Bills → Top-right '...' → Export Billing Statement → For Personal Reconciliation → Download ZIP from email and upload the CSV."
                : "支付宝 App → 我的 → 账单 → 右上角「…」→ 开具交易流水证明 → 用于个人对账 → 发送到邮箱解压出 .csv 文件，直接拖进对账页即可。"}
            </p>
          </div>
          <div className="rounded-xl border border-border p-3 space-y-1">
            <p className="font-semibold text-foreground">
              {lang === "en" ? "WeChat Pay (CSV)" : "微信支付（CSV）"}
            </p>
            <p>
              {lang === "en"
                ? "WeChat → Me → Services → Wallet → Bills → FAQ (top-right) → Download Bill → Personal Reconciliation → Unzip from email."
                : "微信 → 我 → 服务 → 钱包 → 账单 → 右上角「常见问题」→ 下载账单 → 用于个人对账 → 邮箱解压出 .csv 文件上传。"}
            </p>
          </div>
          <div className="rounded-xl border border-border p-3 space-y-1">
            <p className="font-semibold text-foreground">
              {lang === "en"
                ? "Hong Kong Banks (HSBC / Hang Seng / BOCHK / Mox)"
                : "香港银行（汇丰 / 恒生 / 中银 / Mox — 直接拖 PDF！）"}
            </p>
            <p>
              {lang === "en"
                ? "Download your monthly PDF eStatement from mobile banking (or CSV from e-Banking) and drop it directly into Monthly Close — Slipbook renders PDF pages locally."
                : "在手机银行下载月结单 PDF（或网银导出 CSV），直接拖进「月结对账」的上传框。PDF 在你本地浏览器直接转图解析，不用手动转格式。"}
            </p>
          </div>
          <div className="rounded-xl border border-border p-3 space-y-1">
            <p className="font-semibold text-foreground">
              {lang === "en" ? "Octopus / PayMe Screenshots" : "八达通 / PayMe 消费记录截图"}
            </p>
            <p>
              {lang === "en"
                ? "Take a screenshot of your transaction list and upload or Share it to Slipbook — multiple rows are extracted at once."
                : "直接截一张交易记录列表图，在「记一笔」上传或用系统分享发给 Slipbook，一次批量识别多条账单。"}
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Card 3: Install on Phone Home Screen (P0-2 Safari 7-day protection) */}
      <Card id="install" className="border-amber-300 bg-amber-50/30 shadow-none scroll-mt-20">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2 text-amber-950">
            <Smartphone className="h-4 w-4 text-amber-700" />
            {lang === "en"
              ? "3. Add to Home Screen (Prevent Safari 7-Day Data Wipe)"
              : "3. 装到手机主屏幕（防止 iPhone Safari 7 天自动清理数据）"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2.5 text-xs text-amber-950/90 leading-relaxed">
          <p>
            {lang === "en"
              ? "Important for iPhone users: Apple Safari may clear website IndexedDB storage if you don't open a tab for 7 days. Installing Slipbook to your Home Screen turns it into a standalone app protected from 7-day eviction."
              : "iPhone 用户必看：如果只用 Safari 网页打开且连续 7 天未访问，苹果系统可能会自动清空网站本地数据库。添加到主屏幕后作为独立 App 运行，就不会被 7 天规则误删！"}
          </p>
          <ol className="list-decimal pl-5 space-y-1 font-medium">
            <li>
              {lang === "en"
                ? "Open Slipbook in Safari → tap the Share icon (square with upward arrow) at the bottom."
                : "用 Safari 打开 Slipbook → 点底部中央的「分享」图标（方框带向上箭头）。"}
            </li>
            <li>
              {lang === "en"
                ? 'Scroll down and tap "Add to Home Screen" → tap "Add".'
                : "向下滑动，点「添加到主屏幕」→ 右上角点「添加」。"}
            </li>
            <li>
              {lang === "en"
                ? "Android Chrome: tap the 3-dot menu → 'Install App'. You can then Share photos & PDFs directly into Slipbook!"
                : "安卓 Chrome：点右上角菜单 →「安装应用」。安装后从相册点「分享」可以直接把小票截图或 PDF 发票一步发进 Slipbook！"}
            </li>
          </ol>
        </CardContent>
      </Card>

      {/* Card 4: Share-to-Log & Review Inbox */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Share2 className="h-4 w-4" />
            {lang === "en"
              ? "4. Share-to-Log & Review Inbox"
              : "4. 截图/分享即记账 & 待确认箱"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground leading-relaxed">
          <p>
            {lang === "en"
              ? "Share any receipt photo, Octopus screenshot, or e-invoice PDF from your phone into Slipbook to start scanning immediately."
              : "手机安装 Slipbook 后，在相册、微信或邮件里看到消费截图或 PDF 发票，点系统「分享」选 Slipbook 即可直达识别。"}
          </p>
          <p>
            {lang === "en"
              ? "If a photo is blurry or the receipt subtotal doesn't add up to the total, Slipbook won't pollute your ledger — it holds the draft safely in the Review Inbox (/inbox) until you confirm it."
              : "如果照片模糊、字段拿不准，或小票明细加起来和实付差超过 1 分钱，Slipbook 不会瞎入账，而是先放进「待确认箱」等你一眼核对。"}
          </p>
          <Button asChild size="sm" variant="outline" className="h-8 text-xs">
            <Link href="/inbox">
              {lang === "en" ? "Open Review Inbox →" : "打开待确认箱 →"}
            </Link>
          </Button>
        </CardContent>
      </Card>

      {/* Card 5: 8-Term Plain-Language Glossary */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            {lang === "en" ? "5. Plain-Language Glossary (8 Terms)" : "5. 8 个常用词大白话解释"}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          {Object.values(GLOSSARY_TERMS).map((item) => (
            <div
              key={item.key}
              className="rounded-xl border border-border bg-secondary/25 p-3 space-y-1"
            >
              <p className="font-semibold text-foreground">
                {lang === "en" ? item.labelEn : item.labelZh}
              </p>
              <p className="text-muted-foreground leading-relaxed">
                {lang === "en" ? item.summaryEn : item.summaryZh}
              </p>
              <p className="text-[11px] text-foreground/75">
                {lang === "en" ? item.exampleEn : item.exampleZh}
              </p>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Card 6: Backup & FAQ */}
      <Card className="border-border shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <HardDrive className="h-4 w-4" />
            {lang === "en" ? "6. Data Safety & FAQ" : "6. 数据安全与常见问题"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2.5 text-xs text-muted-foreground leading-relaxed">
          <p>
            <strong className="text-foreground">
              {lang === "en" ? "Where is my data stored? " : "我的数据存在哪里？"}
            </strong>
            {lang === "en"
              ? "In your browser's local IndexedDB database. Export a Full Backup ZIP (bills + original receipt images + SHA-256 checksum) anytime in Settings."
              : "默认只存在你当前设备的浏览器本地数据库里。随时可在「设置」导出完整 ZIP 备份包（含全部账单、设置与小票原图，换手机一键恢复）。"}
          </p>
          <p>
            <strong className="text-foreground">
              {lang === "en" ? "What if a receipt scan fails or I'm offline? " : "识别失败或地铁断网怎么办？"}
            </strong>
            {lang === "en"
              ? "Your photo is always kept locally. Offline captures wait in the queue and scan automatically once back online, or you can type the merchant and amount right away."
              : "照片都会先稳稳存在本地。断网拍摄的会自动排队，有网后自动识别进入待确认箱；识别失败也可以直接手填金额保存。"}
          </p>
          <div className="pt-1 flex gap-2">
            <Button asChild size="sm" variant="outline" className="h-8 text-xs">
              <Link href="/settings">
                {lang === "en" ? "Go to Backup & Settings" : "前往备份与设置"}
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
