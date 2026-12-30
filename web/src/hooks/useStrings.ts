"use client";

import { useSyncExternalStore } from "react";
import { DEFAULT_LOCALE, getLocale, stringsFor, subscribeLocale, type AppLocale } from "@/lib/i18n";

/** The app language. The prerendered pages are German, so hydration starts there. */
export function useLocale(): AppLocale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => DEFAULT_LOCALE);
}

/** A catalog in the app language; the component re-renders when it changes. */
export function useStrings<T extends object>(strings: T): T {
  return stringsFor(strings, useLocale());
}
