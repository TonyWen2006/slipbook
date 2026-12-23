"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import {
  LayoutDashboard,
  ScanLine,
  ReceiptText,
  MessageSquareText,
  TrendingUp,
  Settings,
  Download,
  WifiOff,
  Cloud,
  HardDrive,
  FileSpreadsheet,
  Sun,
  Moon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SlipbookLogo } from "@/components/brand/SlipbookLogo";
import { db } from "@/lib/db/dexie";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";
import { cn } from "@/lib/utils";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { lang, toggleLang } = useI18n();
  const { isOnline, cloudSyncEnabled, userEmail, syncing } = useLocalApp();
  const [installEvent, setInstallEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [darkMode, setDarkMode] = useState(false);

  const pendingCount =
    useLiveQuery(
      () =>
        db.expenses
          .filter(
            (e) =>
              e.sync_status === "pending" || e.sync_status === "pending_extract"
          )
          .count(),
      []
    ) ?? 0;

  const draftCount =
    useLiveQuery(
      () =>
        db.expenses
          .filter((e) => !e.is_deleted && e.status === "draft")
          .count(),
      []
    ) ?? 0;

  useEffect(() => {
    const saved = localStorage.getItem("rt_theme");
    const prefersDark =
      saved === "dark" ||
      (!saved && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
    setDarkMode(prefersDark);
    document.documentElement.classList.toggle("dark", prefersDark);
  }, []);

  const toggleTheme = () => {
    const next = !darkMode;
    setDarkMode(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("rt_theme", next ? "dark" : "light");
  };

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const handleInstall = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    setInstallEvent(null);
  };

  const desktopNav = [
    { href: "/dashboard", label: lang === "en" ? "Overview" : "看板", icon: LayoutDashboard },
    { href: "/scan", label: lang === "en" ? "Add" : "记一笔", icon: ScanLine },
    { href: "/expenses", label: lang === "en" ? "History" : "账单", icon: ReceiptText, badge: draftCount },
    { href: "/assistant", label: lang === "en" ? "Ask" : "查账", icon: MessageSquareText },
    { href: "/insights", label: lang === "en" ? "Insights" : "洞察", icon: TrendingUp },
    { href: "/reconcile", label: lang === "en" ? "Import" : "导入对账", icon: FileSpreadsheet },
  ];

  // Plain-language 5-tab mobile bar (no "对账" jargon occupying prime real estate)
  const mobileNav = [
    { href: "/dashboard", label: lang === "en" ? "Home" : "看板", icon: LayoutDashboard },
    { href: "/expenses", label: lang === "en" ? "History" : "账单", icon: ReceiptText, badge: draftCount },
    { href: "/scan", label: lang === "en" ? "Add" : "记一笔", icon: ScanLine, primary: true },
    { href: "/assistant", label: lang === "en" ? "Ask" : "查账", icon: MessageSquareText },
    { href: "/insights", label: lang === "en" ? "Insights" : "洞察", icon: TrendingUp },
  ];

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-card/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <Link
            href="/dashboard"
            className="flex items-center gap-2.5 font-semibold tracking-tight"
          >
            <SlipbookLogo size="md" />
            <span className="text-sm sm:text-[15px]">Slipbook</span>
          </Link>

          <nav className="hidden md:flex items-center gap-1 rounded-full bg-secondary/70 p-1">
            {desktopNav.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-all",
                    active
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                  {item.badge ? (
                    <span className="ml-0.5 rounded-full bg-amber-500 px-1.5 py-0.2 text-[10px] text-white">
                      {item.badge}
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-1">
            {!isOnline ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800">
                <WifiOff className="h-3 w-3" />
                {lang === "en" ? "Offline" : "离线"}
                {pendingCount > 0 ? ` (${pendingCount})` : ""}
              </span>
            ) : cloudSyncEnabled && userEmail ? (
              <Link
                href="/settings"
                className="hidden sm:inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900"
              >
                <Cloud className="h-3 w-3" />
                {syncing
                  ? lang === "en"
                    ? "Syncing"
                    : "同步中"
                  : lang === "en"
                    ? "Synced"
                    : "云同步"}
              </Link>
            ) : (
              <Link
                href="/settings"
                className="hidden sm:inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                <HardDrive className="h-3 w-3" />
                {lang === "en" ? "Local" : "本地"}
              </Link>
            )}

            {installEvent && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleInstall}
                className="h-8 gap-1 rounded-full text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">
                  {lang === "en" ? "Install" : "安装"}
                </span>
              </Button>
            )}

            <Button
              variant="ghost"
              size="icon-sm"
              onClick={toggleTheme}
              className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground"
              title={darkMode ? "Light mode" : "Dark mode"}
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={toggleLang}
              className="h-8 rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {lang === "en" ? "中文" : "EN"}
            </Button>

            <Link
              href="/settings"
              className={cn(
                "inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors",
                pathname === "/settings"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              )}
              title={lang === "en" ? "Settings" : "设置"}
            >
              <Settings className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-7 pb-24 md:pb-12">
        {children}
      </main>

      <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-border/70 bg-card/90 backdrop-blur-md md:hidden pb-safe">
        <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-2">
          {mobileNav.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            if (item.primary) {
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="flex flex-col items-center justify-center"
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md transition-transform active:scale-95">
                    <Icon className="h-5 w-5" />
                  </span>
                </Link>
              );
            }
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors",
                  active ? "text-foreground" : "text-muted-foreground"
                )}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
                {item.badge ? (
                  <span className="absolute right-3 top-0.5 h-2 w-2 rounded-full bg-amber-500" />
                ) : null}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
