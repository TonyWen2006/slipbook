import type { Metadata, Viewport } from "next";
import "./globals.css";
import { I18nProvider } from "@/lib/i18n";
import { LocalAppProvider } from "@/lib/local-mode";
import { SwRegister } from "@/components/pwa/SwRegister";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#0a0a0a",
};

export const metadata: Metadata = {
  title: "Receipt Tracker V2 — Local-First AI Expense Copilot",
  description:
    "Offline-ready Local-first AI receipt scanner, batch statement importer, price tracker, and natural-language expense assistant.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Receipts",
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body className="min-h-screen bg-background text-foreground font-sans">
        <I18nProvider>
          <LocalAppProvider>
            <SwRegister />
            {children}
          </LocalAppProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
