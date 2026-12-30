/**
 * App language of the web interface. Catalogs live next to the code they belong
 * to (`strings.ts` or `<name>Strings.ts`) and always carry both languages, so a
 * missing translation is a type error.
 *
 *  - Components read a catalog through `useStrings` (hooks/useStrings.ts) and
 *    re-render when the language changes.
 *  - Stores, helpers and callbacks read the catalog itself; it answers in the
 *    language active at that moment. Never read one while a module loads: the
 *    text would keep the language of the page load.
 */
export type AppLocale = "de" | "en";

export const DEFAULT_LOCALE: AppLocale = "de";
/** Per device, not per account. Same key and default as the Android app. */
export const LOCALE_STORAGE_KEY = "lr.app-locale.v1";

const LOCALE_TAGS: Record<AppLocale, string> = { de: "de-DE", en: "en-US" };

export function isAppLocale(value: unknown): value is AppLocale {
  return value === "de" || value === "en";
}

function readStoredLocale(): AppLocale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  let stored: string | null;
  try {
    stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch (error) {
    // Blocked storage has its own full-page message (app/providers.tsx). Failing
    // here would stop the scripts before that message can appear.
    if (error instanceof DOMException && error.name === "SecurityError") return DEFAULT_LOCALE;
    throw error;
  }
  if (stored === null || isAppLocale(stored)) return stored ?? DEFAULT_LOCALE;
  console.error(`[i18n] unknown app language ${JSON.stringify(stored)} in ${LOCALE_STORAGE_KEY}; removed`);
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  return DEFAULT_LOCALE;
}

let activeLocale: AppLocale = readStoredLocale();
const listeners = new Set<() => void>();

function activate(locale: AppLocale): void {
  if (locale === activeLocale) return;
  activeLocale = locale;
  listeners.forEach((listener) => listener());
}

export function getLocale(): AppLocale {
  return activeLocale;
}

/** Stores the choice, then switches. Throws without switching when it cannot be stored. */
export function setLocale(locale: AppLocale): void {
  if (!isAppLocale(locale)) throw new Error(`Unsupported app language: ${String(locale)}`);
  if (typeof window !== "undefined") window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  activate(locale);
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Follow a language change made in another tab. */
export function followLocaleOfOtherTabs(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === LOCALE_STORAGE_KEY || event.key === null) activate(readStoredLocale());
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

const catalogsOf = new WeakMap<object, Record<AppLocale, object>>();

/** One catalog in both languages. German sets the shape, English must match it. */
export function defineStrings<T extends object>(catalogs: { de: T; en: NoInfer<T> }): T {
  const strings = new Proxy({} as T, {
    get: (_target, key) => Reflect.get(catalogs[activeLocale], key),
    has: (_target, key) => Reflect.has(catalogs[activeLocale], key),
  });
  catalogsOf.set(strings, catalogs);
  return strings;
}

/** The catalog in one fixed language; components get it from `useStrings`. */
export function stringsFor<T extends object>(strings: T, locale: AppLocale): T {
  const catalogs = catalogsOf.get(strings);
  if (!catalogs) throw new Error("stringsFor needs a catalog made by defineStrings");
  return catalogs[locale] as T;
}

export function localeTag(locale: AppLocale = activeLocale): string {
  return LOCALE_TAGS[locale];
}

const formatters = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();

function formatter<F extends Intl.NumberFormat | Intl.DateTimeFormat>(
  kind: "number" | "date",
  options: object,
  create: (tag: string) => F,
): F {
  const key = `${kind} ${activeLocale} ${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (!found) {
    found = create(localeTag());
    formatters.set(key, found);
  }
  return found as F;
}

/** 1234.5 → "1.234,5" or "1,234.5" */
export function formatNumber(value: number, options: Intl.NumberFormatOptions = {}): string {
  return formatter("number", options, (tag) => new Intl.NumberFormat(tag, options)).format(value);
}

/**
 * Dates and times in the app language; `options` as for Intl.DateTimeFormat.
 * English clocks have no leading zero ("2:05 PM"), so "2-digit" hours only apply to German.
 */
export function formatDate(value: Date | number | string, options: Intl.DateTimeFormatOptions = {}): string {
  const date = value instanceof Date ? value : new Date(value);
  return formatter("date", options, (tag) =>
    new Intl.DateTimeFormat(tag, tag === "en-US" && options.hour === "2-digit" ? { ...options, hour: "numeric" } : options),
  ).format(date);
}
