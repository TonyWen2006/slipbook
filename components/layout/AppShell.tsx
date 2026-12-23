"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  ScanLine,
  ReceiptText,
  Sparkles,
  TrendingUp,
  Settings,
  Download,
  WifiOff,
  Cloud,
  HardDrive,
} from "lucide-react";
import { Button } from "@/components/ui/button";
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

  const navItems = [
    {
      href: "/dashboard",
      label: lang === "en" ? "Dashboard" : "看板",
      icon: LayoutDashboard,
    },
    {
      href: "/expenses",
      label: lang === "en" ? "Expenses" : "账单",
      icon: ReceiptText,
    },
    {
      href: "/scan",
      label: lang === "en" ? "Scan" : "记一笔",
      icon: ScanLine,
      primary: true,
    },
    {
      href: "/insights",
      label: lang === "en" ? "Insights" : "洞察",
      icon: TrendingUp,
    },
    {
      href: "/assistant",
      label: lang === "en" ? "AI Chat" : "查账",
      icon: Sparkles,
    },
  ];

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Top Header */}
      <header className="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <Link
            href="/dashboard"
            className="flex items-center gap-2 font-semibold tracking-tight"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground text-xs font-bold">
              RT
            </span>
            <span className="text-sm sm:text-base">Receipt Tracker</span>
          </Link>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>

          {/* Right Status + Actions */}
          <div className="flex items-center gap-1.5">
            {!isOnline ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                <WifiOff className="h-3 w-3" />
                {lang === "en" ? "Offline" : "离线"}
              </span>
            ) : cloudSyncEnabled && userEmail ? (
              <Link
                href="/settings"
                className="hidden sm:inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700"
              >
                <Cloud className="h-3 w-3" />
                {syncing
                  ? lang === "en"
                    ? "Syncing..."
                    : "同步中..."
                  : lang === "en"
                    ? "Synced"
                    : "云同步"}
              </Link>
            ) : (
              <Link
                href="/settings"
                className="hidden sm:inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
              >
                <HardDrive className="h-3 w-3" />
                {lang === "en" ? "Local" : "本地模式"}
              </Link>
            )}

            {installEvent && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleInstall}
                className="h-8 gap-1 text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">
                  {lang === "en" ? "Install" : "安装"}
                </span>
              </Button>
            )}

            <Button
              variant="ghost"
              size="sm"
              onClick={toggleLang}
              className="h-8 px-2 text-xs font-medium"
            >
              {lang === "en" ? "中文" : "EN"}
            </Button>

            <Link
              href="/settings"
              className={cn(
                "inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors",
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

      {/* Main Content */}
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 pb-24 md:pb-10">
        {children}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-border bg-background/95 backdrop-blur md:hidden pb-safe">
        <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            if (item.primary) {
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="flex flex-col items-center justify-center"
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition-transform active:scale-95">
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
                  "flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors",
                  active ? "text-foreground" : "text-muted-foreground"
                )}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
