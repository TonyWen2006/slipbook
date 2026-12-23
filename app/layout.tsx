import type { Metadata, Viewport } from "next";
import "./globals.css";
import { I18nProvider } from "@/lib/i18n";
import { LocalAppProvider } from "@/lib/local-mode";
import { SwRegister } from "@/components/pwa/SwRegister";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#111113",
};

export const metadata: Metadata = {
  title: "Slipbook — Local-First Receipt & Expense Ledger",
  description:
    "A local-first personal ledger where every transaction matches its proof. Offline PWA with PDF/photo scanning, monthly close, and full ZIP backup.",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon-192x192.png",
    apple: "/icon-192x192.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Slipbook",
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
