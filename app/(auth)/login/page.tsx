"use client";

import React, { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import { useI18n } from "@/lib/i18n";

function LoginFormContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/dashboard";
  const { t, toggleLang } = useI18n();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    searchParams.get("error") ? "Authentication failed. Please try again." : null
  );
  const [message, setMessage] = useState<string | null>(null);

  const configured = isSupabaseConfigured();

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configured) return;

    setLoading(true);
    setError(null);
    setMessage(null);

    try {
      const supabase = createClient();
      if (mode === "signin") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInError) throw signInError;
        router.push(nextPath.startsWith("/") ? nextPath : "/dashboard");
        router.refresh();
      } else {
        const { error: signUpError } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/auth/callback`,
          },
        });
        if (signUpError) throw signUpError;
        setMessage(t.auth.checkEmail);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication error");
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleAuth = async () => {
    if (!configured) return;
    setLoading(true);
    setError(null);

    try {
      const supabase = createClient();
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(
            nextPath
          )}`,
        },
      });
      if (oauthError) throw oauthError;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground text-xs font-bold">
              RT
            </span>
            <span className="font-semibold tracking-tight">{t.appName}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={toggleLang} className="h-8 text-xs">
            {t.nav.langToggle}
          </Button>
        </div>

        {!configured && (
          <div className="rounded-lg border border-neutral-900 bg-neutral-50 p-4 text-xs space-y-1.5 dark:border-neutral-200 dark:bg-neutral-900">
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4" />
              {t.auth.setupTitle}
            </div>
            <p className="text-muted-foreground leading-relaxed">
              {t.auth.setupDesc}
            </p>
          </div>
        )}

        <Card className="border-border shadow-none">
          <CardHeader className="space-y-1">
            <CardTitle className="text-xl">
              {mode === "signin" ? t.auth.title : t.auth.signUpTitle}
            </CardTitle>
            <CardDescription>{t.auth.subtitle}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {error}
              </div>
            )}
            {message && (
              <div className="rounded-md border border-border bg-secondary px-3 py-2 text-xs text-foreground">
                {message}
              </div>
            )}

            <Button
              type="button"
              variant="outline"
              className="w-full h-10"
              onClick={handleGoogleAuth}
              disabled={loading || !configured}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.24-.92 2.29-1.97 3v2.49h3.19c1.86-1.71 2.94-4.24 2.94-7.24 0-.42-.04-.83-.25-1.23Z"
                />
                <path
                  fill="currentColor"
                  d="M12.17 22c2.66 0 4.89-.88 6.52-2.38l-3.19-2.49c-.88.59-2.01.94-3.33.94-2.56 0-4.73-1.73-5.51-4.05H3.37v2.56A9.83 9.83 0 0 0 12.17 22Z"
                />
                <path
                  fill="currentColor"
                  d="M6.66 14.02A5.9 5.9 0 0 1 6.35 12c0-.7.12-1.38.31-2.02V7.42H3.37A9.83 9.83 0 0 0 2.34 12c0 1.59.38 3.09 1.03 4.58l3.29-2.56Z"
                />
                <path
                  fill="currentColor"
                  d="M12.17 5.93c1.45 0 2.74.5 3.76 1.48l2.82-2.82C17.05 3.01 14.82 2 12.17 2a9.83 9.83 0 0 0-8.8 5.42l3.29 2.56c.78-2.32 2.95-4.05 5.51-4.05Z"
                />
              </svg>
              {t.auth.googleBtn}
            </Button>

            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-card px-2 text-muted-foreground">
                  {t.auth.or}
                </span>
              </div>
            </div>

            <form onSubmit={handleEmailAuth} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="email">{t.auth.email}</Label>
                <Input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t.auth.emailPlaceholder}
                  disabled={loading || !configured}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password">{t.auth.password}</Label>
                <Input
                  id="password"
                  type="password"
                  required
                  minLength={6}
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t.auth.passwordPlaceholder}
                  disabled={loading || !configured}
                />
              </div>

              <Button
                type="submit"
                className="w-full h-10"
                disabled={loading || !configured}
              >
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                {mode === "signin" ? t.auth.signInBtn : t.auth.signUpBtn}
              </Button>
            </form>

            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => {
                  setMode(mode === "signin" ? "signup" : "signin");
                  setError(null);
                  setMessage(null);
                }}
                className="text-xs text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
              >
                {mode === "signin"
                  ? t.auth.switchToSignUp
                  : t.auth.switchToSignIn}
              </button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-background" />}>
      <LoginFormContent />
    </Suspense>
  );
}
