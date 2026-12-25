"use client";

import React, { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { safeAuthNext } from "@/lib/auth-navigation";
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
import { SlipbookLogo } from "@/components/brand/SlipbookLogo";
import { useI18n } from "@/lib/i18n";

function LoginFormContent() {
  const searchParams = useSearchParams();
  const nextPath = safeAuthNext(searchParams.get("next"));
  const { t, toggleLang } = useI18n();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [callbackNotice, setCallbackNotice] = useState(
    searchParams.get("notice") === "confirmation_retry" || Boolean(searchParams.get("error"))
  );
  const [canResend, setCanResend] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const configured = isSupabaseConfigured();

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configured) return;

    setLoading(true);
    setError(null);
    setMessage(null);
    setCallbackNotice(false);
    setCanResend(false);

    try {
      const supabase = createClient();
      if (mode === "signin") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInError) throw signInError;
        window.location.assign(nextPath);
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/auth/callback`,
          },
        });
        if (signUpError) throw signUpError;
        if (data.session) {
          window.location.assign(nextPath);
          return;
        }
        setMessage(t.auth.checkEmail);
        setCanResend(true);
      }
    } catch (err) {
      const code = typeof err === "object" && err && "code" in err ? err.code : undefined;
      if (code === "email_not_confirmed") {
        setCanResend(true);
        setError(t.auth.emailNotConfirmed);
      } else if (code === "invalid_credentials") {
        setError(t.auth.invalidCredentials);
      } else {
        setError(err instanceof Error ? err.message : t.auth.authError);
      }
    } finally {
      setLoading(false);
    }
  };

  const resendConfirmation = async () => {
    if (!configured || !email.trim() || loading) return;
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      const { error } = await createClient().auth.resend({
        type: "signup",
        email: email.trim(),
        options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
      });
      if (error) throw error;
      setMessage(t.auth.checkEmail);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.auth.authError);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <SlipbookLogo size="md" />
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
            {callbackNotice && (
              <div role="status" className="rounded-md border border-border bg-secondary px-3 py-2 text-xs text-foreground leading-relaxed">
                {t.auth.confirmationRetry}
              </div>
            )}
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

            {canResend && (
              <Button type="button" variant="outline" className="w-full" disabled={loading || !email.trim()} onClick={resendConfirmation}>
                {t.auth.resendEmail}
              </Button>
            )}
            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => {
                  setMode(mode === "signin" ? "signup" : "signin");
                  setError(null);
                  setMessage(null);
                  setCallbackNotice(false);
                  setCanResend(false);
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
