import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { safeAuthNext } from "@/lib/auth-navigation";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = safeAuthNext(searchParams.get("next"));
  const signIn = new URL("/login", origin);
  signIn.searchParams.set("next", next);

  if (code) {
    try {
      const supabase = await createServerSupabaseClient();
      if (supabase) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (!error) {
          return NextResponse.redirect(new URL(next, origin));
        }
        // Email confirmation and session exchange are separate operations. A
        // confirmation opened in another browser may lack the PKCE verifier.
        // Never assume the email was confirmed merely because a code exists.
      }
    } catch {
      // A failed or expired callback should still lead to usable password login.
    }
  }

  signIn.searchParams.set("notice", "confirmation_retry");
  return NextResponse.redirect(signIn);
}
