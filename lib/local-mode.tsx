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
  isOfflineRates,
  refreshExchangeRates,
  setPrimaryCurrency as savePrimaryCurrency,
} from "@/lib/exchange-rates";
import {
  createDefaultOnboardingState,
  incrementVisitCount,
  loadOnboardingState,
  markTaskDone,
  subscribeOnboarding,
  type OnboardingState,
} from "@/lib/onboarding";
import { REAL_LEDGER_ID, SANDBOX_LEDGER_ID } from "@/lib/sample-data";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { Currency } from "@/lib/types/expense";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface LocalAppContextValue {
  isOnline: boolean;
  storagePersisted: boolean;
  recheckStoragePersisted: () => Promise<boolean>;
  isStandalonePwa: boolean;
  isIOSDevice: boolean;
  canInstallPwa: boolean;
  promptInstallPwa: () => Promise<"accepted" | "dismissed" | "unavailable">;
  userId: string;
  userEmail: string | null;
  cloudSyncEnabled: boolean;
  setCloudSyncEnabled: (enabled: boolean) => void;
  primaryCurrency: Currency;
  setPrimaryCurrency: (c: Currency) => void;
  rates: Record<string, number>;
  ratesDate: string;
  isOfflineFx: boolean;
  syncing: boolean;
  lastSyncedAt: string | null;
  triggerSync: (extractOffline?:boolean) => Promise<SyncResult>;
  syncError: string | null;
  refreshRates: () => Promise<void>;
  onboarding: OnboardingState;
  isSandbox: boolean;
  activeLedgerId: string;
}

const CLOUD_SYNC_KEY = "rt_cloud_sync_enabled_v2";

const LocalAppContext = createContext<LocalAppContextValue>({
  isOnline: true,
  storagePersisted: false,
  recheckStoragePersisted: async () => false,
  isStandalonePwa: false,
  isIOSDevice: false,
  canInstallPwa: false,
  promptInstallPwa: async () => "unavailable",
  userId: "local",
  userEmail: null,
  cloudSyncEnabled: false,
  setCloudSyncEnabled: () => {},
  primaryCurrency: "HKD",
  setPrimaryCurrency: () => {},
  rates: FALLBACK_RATES,
  ratesDate: "offline",
  isOfflineFx: true,
  syncing: false,
  lastSyncedAt: null,
  syncError: null,
  triggerSync: async () => ({
    pushed: 0,
    pulled: 0,
    conflicts: 0,
    extractedOffline: 0,
  }),
  refreshRates: async () => {},
  onboarding: createDefaultOnboardingState(),
  isSandbox: false,
  activeLedgerId: REAL_LEDGER_ID,
});

export function LocalAppProvider({ children }: { children: React.ReactNode }) {
  const [isOnline, setIsOnline] = useState(true);
  const [storagePersisted, setStoragePersisted] = useState(false);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [isIOSDevice, setIsIOSDevice] = useState(false);
  const [installPromptEvent, setInstallPromptEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [userId, setUserId] = useState("local");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [cloudSyncEnabled, setCloudSyncState] = useState(false);
  const [primaryCurrency, setPrimaryCurrencyState] = useState<Currency>("HKD");
  const [rates, setRates] = useState<Record<string, number>>(FALLBACK_RATES);
  const [ratesDate, setRatesDate] = useState("offline");
  const [syncing, setSyncing] = useState(false);
  const [syncError,setSyncError]=useState<string|null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [onboarding, setOnboarding] = useState<OnboardingState>(() =>
    createDefaultOnboardingState()
  );

  const recheckStoragePersisted = useCallback(async (): Promise<boolean> => {
    const ok = await requestPersistentStorage();
    setStoragePersisted(ok);
    return ok;
  }, []);

  const promptInstallPwa = useCallback(async (): Promise<
    "accepted" | "dismissed" | "unavailable"
  > => {
    if (!installPromptEvent) return "unavailable";
    try {
      const outcome = await installPromptEvent.prompt();
      setInstallPromptEvent(null);
      if (outcome?.outcome === "accepted") {
        setIsStandalonePwa(true);
        markTaskDone("install_pwa");
        return "accepted";
      }
      return "dismissed";
    } catch {
      return "unavailable";
    }
  }, [installPromptEvent]);

  const setCloudSyncEnabled = useCallback((enabled: boolean) => {
    setCloudSyncState(enabled && userId !== "local");
    if (typeof window !== "undefined") {
      localStorage.setItem(`${CLOUD_SYNC_KEY}:${userId}`, enabled ? "true" : "false");
    }
  }, [userId]);

  const setPrimaryCurrency = useCallback((c: Currency) => {
    setPrimaryCurrencyState(c);
    savePrimaryCurrency(c);
  }, []);

  const triggerSync = useCallback(async (extractOffline=true): Promise<SyncResult> => {
    setSyncing(true);
    try {
      const result = cloudSyncEnabled && !onboarding.sandbox
        ? await syncWithSupabase(extractOffline)
        : {
            pushed: 0,
            pulled: 0,
            conflicts: 0,
            extractedOffline: extractOffline ? await processOfflineExtractions(userId, onboarding.sandbox ? SANDBOX_LEDGER_ID : REAL_LEDGER_ID) : 0,
          };
      setLastSyncedAt(getLastSyncedAt(userId));
      setSyncError(result.error??null);
      return result;
    } finally {
      setSyncing(false);
    }
  }, [cloudSyncEnabled, userId, onboarding.sandbox]);

  const refreshRates = useCallback(async () => {
    const updated = await refreshExchangeRates(true);
    setRates(updated.rates);
    setRatesDate(updated.date);
  }, []);

  useEffect(() => {
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);
    setPrimaryCurrencyState(getPrimaryCurrency());
    setLastSyncedAt(getLastSyncedAt());
    const refreshSettings=()=>setPrimaryCurrencyState(getPrimaryCurrency());
    window.addEventListener("rt-settings-changed",refreshSettings);

    // Detect standalone PWA + iOS Safari for 7-day eviction protection guidance
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    const ios =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    setIsStandalonePwa(standalone);
    setIsIOSDevice(ios);

    // Load & track onboarding state
    const initial = incrementVisitCount();
    setOnboarding(initial);
    const unsubOnboarding = subscribeOnboarding(() => {
      setOnboarding(loadOnboardingState());
    });

    const cached = getCachedExchangeRates();
    setRates(cached.rates);
    setRatesDate(cached.date);


    void ensureSeedData();
    requestPersistentStorage().then(setStoragePersisted);
    refreshExchangeRates(false).then((fx) => {
      setRates(fx.rates);
      setRatesDate(fx.date);
    });

    let unsubAuth: (() => void) | undefined;
    if (isSupabaseConfigured()) {
      const supabase = createClient();
      supabase.auth.getUser().then(({ data }) => {
        if (data.user) {
          setUserId(data.user.id);
          setUserEmail(data.user.email ?? null);
          setLastSyncedAt(getLastSyncedAt(data.user.id));
          setCloudSyncState(localStorage.getItem(`${CLOUD_SYNC_KEY}:${data.user.id}`) === "true");
        }
      });

      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.user) {
          setUserId(session.user.id);
          setUserEmail(session.user.email ?? null);
          setLastSyncedAt(getLastSyncedAt(session.user.id));
          setCloudSyncState(localStorage.getItem(`${CLOUD_SYNC_KEY}:${session.user.id}`) === "true");
        } else {
          setUserId("local");
          setUserEmail(null);
          setLastSyncedAt(null);
          setSyncError(null);
          setCloudSyncState(false);
        }
      });
      unsubAuth = () => subscription.unsubscribe();
    }

    return () => {
      window.removeEventListener("rt-settings-changed",refreshSettings);
      unsubOnboarding();
      unsubAuth?.();
    };
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void triggerSync();
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvent(e as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setInstallPromptEvent(null);
      setIsStandalonePwa(true);
      markTaskDone("install_pwa");
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, [triggerSync]);

  useEffect(() => {
    if (isOnline && userId !== "local" && cloudSyncEnabled && !onboarding.sandbox) {
      void triggerSync();
      const refresh=()=>{if(document.visibilityState==="visible")void triggerSync(false);};
      const timer=window.setInterval(refresh,60_000);
      document.addEventListener("visibilitychange",refresh);
      return()=>{clearInterval(timer);document.removeEventListener("visibilitychange",refresh);};
    }
  }, [isOnline, userId, cloudSyncEnabled, triggerSync, onboarding.sandbox]);

  const isSandbox = Boolean(onboarding.sandbox);
  const activeLedgerId = isSandbox ? SANDBOX_LEDGER_ID : REAL_LEDGER_ID;

  return (
    <LocalAppContext.Provider
      value={{
        isOnline,
        storagePersisted,
        recheckStoragePersisted,
        isStandalonePwa,
        isIOSDevice,
        canInstallPwa: Boolean(installPromptEvent),
        promptInstallPwa,
        userId,
        userEmail,
        cloudSyncEnabled,
        setCloudSyncEnabled,
        primaryCurrency,
        setPrimaryCurrency,
        rates,
        ratesDate,
        isOfflineFx: isOfflineRates(ratesDate),
        syncing,
        lastSyncedAt,
        syncError,
        triggerSync,
        refreshRates,
        onboarding,
        isSandbox,
        activeLedgerId,
      }}
    >
      {children}
    </LocalAppContext.Provider>
  );
}

export function useLocalApp() {
  return useContext(LocalAppContext);
}
