import { formatStrings } from "./formatStrings";
import { formatNumber } from "./i18n";

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Compact number, e.g. 1839543 → "1,8 Mio." or "1.8M". */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  return formatNumber(n, { notation: "compact", maximumFractionDigits: 1 });
}

/**
 * Relative release date, e.g. "heute", "gestern", "vor 5 Tagen" or "today",
 * "yesterday", "5 days ago". Expects an ISO date (YYYY-MM-DD); returns "" if unparseable.
 */
export function formatRelativeDate(iso: string | undefined): string {
  if (!iso) return "";
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(new Date()) - startOfDay(then)) / 86_400_000);
  if (days <= 0) return formatStrings.today;
  if (days === 1) return formatStrings.yesterday;
  if (days < 7) return formatStrings.daysAgo(days);
  if (days < 14) return formatStrings.weeksAgo(1);
  if (days < 31) return formatStrings.weeksAgo(Math.floor(days / 7));
  if (days < 61) return formatStrings.monthsAgo(1);
  return formatStrings.monthsAgo(Math.floor(days / 30));
}
