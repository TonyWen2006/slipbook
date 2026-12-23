import React from "react";
import { cn } from "@/lib/utils";

interface SlipbookLogoProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

/**
 * Minimalist Slipbook receipt mark (replaces initials badge).
 */
export function SlipbookLogo({ size = "md", className }: SlipbookLogoProps) {
  const boxClass =
    size === "sm"
      ? "h-6 w-6 rounded-md"
      : size === "lg"
        ? "h-11 w-11 rounded-2xl"
        : "h-7 w-7 rounded-lg";
  const svgClass =
    size === "sm" ? "h-3.5 w-3.5" : size === "lg" ? "h-6 w-6" : "h-4 w-4";

  return (
    <span
      className={cn(
        "inline-flex items-center justify-center bg-primary text-primary-foreground shadow-xs shrink-0",
        boxClass,
        className
      )}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={svgClass}
      >
        <path d="M5 3v18l2.5-1.5L10 21l2-1.5L14 21l2.5-1.5L19 21V3H5Z" />
        <path d="M9 8h6" />
        <path d="M9 12h6" />
        <path d="M9 16h3.5" />
      </svg>
    </span>
  );
}
