"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { ensureSeedData, requestPersistentStorage } from "@/lib/db/dexie";
import {
  getLastSyncedAt,
  processOfflineExtractions,
  syncWithSupabase,
  type SyncResult,
} from "@/lib/db/sync";
import {
  FALLBACK_RATES,
  getCachedExchangeRates,
  getPrimaryCurrency,
  refreshExchangeRates,
  setPrimaryCurrency as savePrimaryCurrency,
} from "@/lib/exchange-rates";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { Currency } from "@/lib/types/expense";

const CLOUD_SYNC_KEY = "rt_cloud_sync_enabled_v2";

interface LocalAppContextValue {
  isOnline: boolean;
  storagePersisted: boolean;
  userId: string;
  userEmail: string | null;
  cloudSyncEnabled: boolean;
  setCloudSyncEnabled: (enabled: boolean) => void;
  primaryCurrency: Currency;
  setPrimaryCurrency: (c: Currency) => void;
  rates: Record<string, number>;
  ratesDate: string;
  syncing: boolean;
  lastSyncedAt: string | null;
  triggerSync: () => Promise<SyncResult>;
  refreshRates: () => Promise<void>;
}

const LocalAppContext = createContext<LocalAppContextValue>({
  isOnline: true,
  storagePersisted: false,
  userId: "local",
  userEmail: null,
  cloudSyncEnabled: false,
  setCloudSyncEnabled: () => {},
  primaryCurrency: "HKD",
  setPrimaryCurrency: () => {},
  rates: FALLBACK_RATES,
  ratesDate: "offline",
  syncing: false,
  lastSyncedAt: null,
  triggerSync: async () => ({ pushed: 0, pulled: 0, conflicts: 0, extractedOffline: 0 }),
  refreshRates: async () => {},
});

export function LocalAppProvider({ children }: { children: React.ReactNode }) {
  const [isOnline, setIsOnline] = useState(true);
  const [storagePersisted, setStoragePersisted] = useState(false);
  const [userId, setUserId] = useState("local");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [cloudSyncEnabled, setCloudSyncState] = useState(false);
  const [primaryCurrency, setPrimaryCurrencyState] = useState<Currency>("HKD");
  const [rates, setRates] = useState<Record<string, number>>(FALLBACK_RATES);
  const [ratesDate, setRatesDate] = useState("offline");
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const setCloudSyncEnabled = useCallback((enabled: boolean) => {
    setCloudSyncState(enabled);
    if (typeof window !== "undefined") {
      localStorage.setItem(CLOUD_SYNC_KEY, enabled ? "true" : "false");
    }
  }, []);

  const setPrimaryCurrency = useCallback((c: Currency) => {
    setPrimaryCurrencyState(c);
    savePrimaryCurrency(c);
  }, []);

  const triggerSync = useCallback(async (): Promise<SyncResult> => {
    setSyncing(true);
    try {
      const result = cloudSyncEnabled
        ? await syncWithSupabase()
        : {
            pushed: 0,
            pulled: 0,
            conflicts: 0,
            extractedOffline: await processOfflineExtractions(),
          };
      setLastSyncedAt(getLastSyncedAt());
      return result;
    } finally {
      setSyncing(false);
    }
  }, [cloudSyncEnabled]);

  const refreshRates = useCallback(async () => {
    const updated = await refreshExchangeRates(true);
    setRates(updated.rates);
    setRatesDate(updated.date);
  }, []);

  // Initialize storage persistence, FX rates, settings, and Supabase auth listener
  useEffect(() => {
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);
    setPrimaryCurrencyState(getPrimaryCurrency());
    setLastSyncedAt(getLastSyncedAt());

    const cached = getCachedExchangeRates();
    setRates(cached.rates);
    setRatesDate(cached.date);

    const savedSync = localStorage.getItem(CLOUD_SYNC_KEY);
    if (savedSync === "true") {
      setCloudSyncState(true);
    }

    void ensureSeedData();
    requestPersistentStorage().then(setStoragePersisted);
    refreshExchangeRates(false).then((fx) => {
      setRates(fx.rates);
      setRatesDate(fx.date);
    });

    if (isSupabaseConfigured()) {
      const supabase = createClient();
      supabase.auth.getUser().then(({ data }) => {
        if (data.user) {
          setUserId(data.user.id);
          setUserEmail(data.user.email ?? null);
          if (savedSync === null) {
            setCloudSyncState(true);
          }
        }
      });

      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.user) {
          setUserId(session.user.id);
          setUserEmail(session.user.email ?? null);
        } else {
          setUserId("local");
          setUserEmail(null);
          setCloudSyncState(false);
        }
      });

      return () => subscription.unsubscribe();
    }
  }, []);

  // Listen to online/offline events and auto-sync when connectivity returns
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void triggerSync();
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [triggerSync]);

  // Trigger initial sync if user is signed in & cloudSyncEnabled
  useEffect(() => {
    if (isOnline && userId !== "local" && cloudSyncEnabled) {
      void triggerSync();
    }
  }, [isOnline, userId, cloudSyncEnabled, triggerSync]);

  return (
    <LocalAppContext.Provider
      value={{
        isOnline,
        storagePersisted,
        userId,
        userEmail,
        cloudSyncEnabled,
        setCloudSyncEnabled,
        primaryCurrency,
        setPrimaryCurrency,
        rates,
        ratesDate,
        syncing,
        lastSyncedAt,
        triggerSync,
        refreshRates,
      }}
    >
      {children}
    </LocalAppContext.Provider>
  );
}

export function useLocalApp() {
  return useContext(LocalAppContext);
}
