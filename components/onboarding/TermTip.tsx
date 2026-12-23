"use client";

import React, { useState } from "react";
import { HelpCircle } from "lucide-react";
import { GLOSSARY_TERMS, type TermKey } from "@/lib/onboarding";
import { useI18n } from "@/lib/i18n";

export function TermTip({ term }: { term: TermKey }) {
  const { lang } = useI18n();
  const [open, setOpen] = useState(false);
  const info = GLOSSARY_TERMS[term];
  if (!info) return null;

  return (
    <span className="relative inline-flex items-center align-middle">
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 180)}
        aria-label={lang === "en" ? `Explain ${info.labelEn}` : `解释「${info.labelZh}」`}
        className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground hover:text-foreground transition-colors"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute left-1/2 bottom-full z-50 mb-1.5 w-60 -translate-x-1/2 rounded-xl border border-border bg-card p-3 text-left text-xs text-foreground shadow-lg"
        >
          <span className="block font-semibold">
            {lang === "en" ? info.labelEn : info.labelZh}
          </span>
          <span className="mt-1 block text-muted-foreground leading-relaxed">
            {lang === "en" ? info.summaryEn : info.summaryZh}
          </span>
          <span className="mt-1 block text-[11px] text-foreground/80">
            {lang === "en" ? info.exampleEn : info.exampleZh}
          </span>
        </span>
      )}
    </span>
  );
}
