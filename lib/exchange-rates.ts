"use client";

import type { Currency } from "@/lib/types/expense";

export interface ExchangeRatesCache {
  base: "USD";
  date: string;
  fetchedAt: number;
  rates: Record<string, number>;
}

const RATES_STORAGE_KEY = "rt_exchange_rates_v2";
const PRIMARY_CURRENCY_KEY = "rt_primary_currency_v2";
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Sensible offline fallback rates relative to 1 USD
export const FALLBACK_RATES: Record<string, number> = {
  USD: 1,
  HKD: 7.78,
  CNY: 7.25,
  JPY: 155,
  EUR: 0.92,
  GBP: 0.79,
};

export function getPrimaryCurrency(): Currency {
  if (typeof window === "undefined") return "HKD";
  const saved = localStorage.getItem(PRIMARY_CURRENCY_KEY);
  if (saved && saved in FALLBACK_RATES) {
    return saved as Currency;
  }
  return "HKD";
}

export function setPrimaryCurrency(currency: Currency): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(PRIMARY_CURRENCY_KEY, currency);
  window.dispatchEvent(new Event("rt-settings-changed"));
}

export function getCachedExchangeRates(): ExchangeRatesCache {
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(RATES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ExchangeRatesCache;
        if (parsed?.rates?.HKD && parsed?.rates?.CNY) {
          return parsed;
        }
      }
    } catch {
      // ignore corrupted cache
    }
  }
  return {
    base: "USD",
    date: "offline",
    fetchedAt: 0,
    rates: { ...FALLBACK_RATES },
  };
}

/**
 * Fetches latest daily FX rates from Frankfurter API (free, no key needed)
 * and caches them for 24 hours in localStorage.
 */
export async function refreshExchangeRates(
  force = false
): Promise<ExchangeRatesCache> {
  const cached = getCachedExchangeRates();
  if (!force && Date.now() - cached.fetchedAt < ONE_DAY_MS) {
    return cached;
  }

  try {
    const res = await fetch(
      "https://api.frankfurter.app/latest?from=USD&to=HKD,CNY,JPY,EUR,GBP",
      { cache: "no-store" }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const next: ExchangeRatesCache = {
      base: "USD",
      date: data.date || new Date().toISOString().slice(0, 10),
      fetchedAt: Date.now(),
      rates: {
        ...FALLBACK_RATES,
        ...(data.rates || {}),
        USD: 1,
      },
    };
    if (typeof window !== "undefined") {
      localStorage.setItem(RATES_STORAGE_KEY, JSON.stringify(next));
    }
    return next;
  } catch {
    return cached;
  }
}

export function isOfflineRates(ratesDate: string | null | undefined): boolean {
  return !ratesDate || ratesDate === "offline";
}

export function convertAmount(
  amount: number,
  from: string,
  to: string,
  rates: Record<string, number> = FALLBACK_RATES
): number {
  if (!Number.isFinite(amount)) return 0;
  if (from === to) return Number(amount.toFixed(2));
  const fromRate = rates[from] ?? FALLBACK_RATES[from];
  const toRate = rates[to] ?? FALLBACK_RATES[to];
  if (!fromRate || !toRate) {
    throw new Error(`Unsupported currency conversion: ${from} -> ${to}`);
  }
  const usd = amount / fromRate;
  return Number((usd * toRate).toFixed(2));
}
