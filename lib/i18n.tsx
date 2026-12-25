"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { zh, type Dictionary } from "./locales/zh";
import { en } from "./locales/en";

export type Lang = "zh" | "en";

interface I18nContextValue {
  lang: Lang;
  t: Dictionary;
  toggleLang: () => void;
  setLang: (lang: Lang) => void;
}

const I18nContext = createContext<I18nContextValue>({
  lang: "zh",
  t: zh,
  toggleLang: () => {},
  setLang: () => {},
});

const STORAGE_KEY = "receipt_tracker_lang";

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>("zh");

  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "zh") {
      // Hydrate from browser storage after the initial SSR-compatible render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLangState(saved);
      document.documentElement.lang = saved === "en" ? "en" : "zh-CN";
    }
    const refresh=()=>{const next=localStorage.getItem(STORAGE_KEY)==="en"?"en":"zh";setLangState(next);document.documentElement.lang=next==="en"?"en":"zh-CN";};
    window.addEventListener("rt-settings-changed",refresh);
    return()=>window.removeEventListener("rt-settings-changed",refresh);
  }, []);

  const setLang = (next: Lang) => {
    setLangState(next);
    localStorage.setItem(STORAGE_KEY, next);
    document.documentElement.lang = next === "en" ? "en" : "zh-CN";
  };

  const toggleLang = () => {
    setLang(lang === "zh" ? "en" : "zh");
  };

  const t = lang === "en" ? en : zh;

  return (
    <I18nContext.Provider value={{ lang, t, toggleLang, setLang }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
