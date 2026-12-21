import { getActiveLocale, type AppLocale } from './index';

/** A number with fixed decimals the way the app language writes it: "44,1" or "44.1". */
export function formatDecimal(value: number, digits: number, locale: AppLocale = getActiveLocale()): string {
  const fixed = value.toFixed(digits);
  return locale === 'de' ? fixed.replace('.', ',') : fixed;
}
