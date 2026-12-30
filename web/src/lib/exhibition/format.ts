/** Number, date and text formatting of the Hörjahr exhibition (spec §4.3) in the app language. */
import { formatNumber, getLocale, type AppLocale } from "../i18n";
import { calendarStrings } from "./calendarStrings";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";
import { t, tn } from "./strings";

/** The server sends its own texts in both languages; this is the one to show. */
export function serverText<K extends string, S extends Readonly<Record<`${K}_${AppLocale}`, string | null>>>(
  source: S,
  field: K,
): S[`${K}_${AppLocale}`] {
  return source[`${field}_${getLocale()}` as const];
}

function assertFinite(value: number, what: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Exhibition format: ${what} is not a finite number (${String(value)}).`);
  }
}

/** `14212` → „14.212“ / “14,212”. */
export function fmtInt(value: number): string {
  assertFinite(value, "integer");
  return formatNumber(Math.round(value), { maximumFractionDigits: 0, useGrouping: "always" });
}

/** One decimal: `1.1667` → „1,2“ / “1.2”. */
export function fmtDecimal(value: number, digits = 1): string {
  assertFinite(value, "decimal");
  return formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/**
 * Short durations for labels: ≥ 10 h → „912 Std.“, ≥ 1 h → „6 Std. 12 Min.“, else „47 Min.“.
 * Mono labels uppercase them („912 STD.“).
 */
export function fmtDuration(sec: number): string {
  assertFinite(sec, "duration");
  if (sec < 0) throw new Error(`Exhibition format: negative duration (${sec}).`);
  const totalMin = Math.round(sec / 60);
  if (sec >= 36000) return t("fmt.hours", { h: fmtInt(Math.round(sec / 3600)) });
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const min = totalMin % 60;
    return min === 0 ? t("fmt.hours", { h }) : t("fmt.hoursMinutes", { h, m: min });
  }
  return t("fmt.minutes", { m: totalMin });
}

/**
 * Durations in sentences: ≥ 10 h → „97 Stunden“, ≥ 1 h → „4 Std. 14 Min.“ (whole hours:
 * „4 Stunden“), else „58 Minuten“; singular „1 Stunde“, „1 Minute“.
 */
export function fmtDurationLong(sec: number): string {
  assertFinite(sec, "duration");
  if (sec < 0) throw new Error(`Exhibition format: negative duration (${sec}).`);
  const totalMin = Math.round(sec / 60);
  const hours = (h: number) => tn("fmt.long.hours", h, { h: fmtInt(h) });
  if (sec >= 36000) return hours(Math.round(sec / 3600));
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const min = totalMin % 60;
    return min === 0 ? hours(h) : t("fmt.long.hoursMinutes", { h, m: min });
  }
  return tn("fmt.long.minutes", totalMin, { m: totalMin });
}

/**
 * Listening time as one headline figure: whole minutes below an hour („20 Minuten“), else
 * rounded hours („283 Stunden“ for 282.6 h; Android `LoggeRythmWrappedFormat.listening` rounds
 * the same way). Never „0 Stunden“.
 */
export function listeningAmount(sec: number): { n: number; unit: "hours" | "minutes" } {
  assertFinite(sec, "listening time");
  if (sec < 0) throw new Error(exhibitionErrorStrings.negativeListening(sec));
  const minutes = Math.round(sec / 60);
  if (minutes < 60) return { n: minutes, unit: "minutes" };
  return { n: Math.round(sec / 3600), unit: "hours" };
}

/** Listening time in a sentence: „283 Stunden“, „1 Stunde“, „20 Minuten“, „1 Minute“. */
export function fmtListening(sec: number): string {
  const { n, unit } = listeningAmount(sec);
  if (unit === "minutes") return tn("fmt.long.minutes", n, { m: fmtInt(n) });
  return tn("fmt.long.hours", n, { h: fmtInt(n) });
}

/** Whole hours, for display numerals: `3283200` → „912“. */
export function fmtHoursNumber(sec: number): string {
  assertFinite(sec, "duration");
  return fmtInt(Math.round(sec / 3600));
}

function parseLocalDate(date: string): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!match) throw new Error(`Exhibition format: invalid date ${JSON.stringify(date)}.`);
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

/** „14. März“, or „14. März 2025“ when the year differs from the exhibition year. */
export function fmtDate(date: string, exhibitionYear: number): string {
  const { y, m, d } = parseLocalDate(date);
  const month = calendarStrings.months[m - 1];
  return y === exhibitionYear ? t("fmt.dateDay", { d, month }) : t("fmt.dateDayYear", { d, month, year: y });
}

/** Day + month name, uppercase, for mono labels: „14. MÄRZ“. */
export function fmtDateMono(date: string, exhibitionYear: number): string {
  return fmtDate(date, exhibitionYear).toUpperCase();
}

/** „02:41“ from minutes since local midnight. */
export function fmtMinuteOfDay(minute: number): string {
  assertFinite(minute, "time of day");
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** „02:41“ from an ISO local datetime (`2026-03-14T02:41:07+01:00`). */
export function fmtTimeOf(atLocal: string): string {
  const match = /T(\d{2}):(\d{2})/.exec(atLocal);
  if (!match) throw new Error(`Exhibition format: invalid time ${JSON.stringify(atLocal)}.`);
  return `${match[1]}:${match[2]}`;
}

/** „02:41:07“ from an ISO local datetime. */
export function fmtTimeSecondsOf(atLocal: string): string {
  const match = /T(\d{2}):(\d{2}):(\d{2})/.exec(atLocal);
  if (!match) throw new Error(`Exhibition format: invalid time ${JSON.stringify(atLocal)}.`);
  return `${match[1]}:${match[2]}:${match[3]}`;
}

export function dateOfLocal(atLocal: string): string {
  return atLocal.slice(0, 10);
}

/** Weekday (Mon = 0) of a local calendar date. */
export function weekdayOf(date: string): number {
  const { y, m, d } = parseLocalDate(date);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** Local date string of a day index in the exhibition year. */
export function dateOfDayIndex(year: number, dayIndex: number): string {
  return new Date(Date.UTC(year, 0, 1 + dayIndex)).toISOString().slice(0, 10);
}

/** „Di, 14. März“. */
export function fmtWeekdayDate(date: string, exhibitionYear: number): string {
  return `${calendarStrings.weekdaysShort[weekdayOf(date)]}, ${fmtDate(date, exhibitionYear)}`;
}

export function quote(title: string): string {
  return t("fmt.quote", { title });
}

export function monthName(month: number): string {
  const name = calendarStrings.months[month - 1];
  if (!name) throw new Error(`Exhibition format: month ${month} does not exist.`);
  return name;
}

export function monthShort(month: number): string {
  const name = calendarStrings.monthsShort[month - 1];
  if (!name) throw new Error(`Exhibition format: month ${month} does not exist.`);
  return name;
}

/** „STAND 2. DEZEMBER“ for a Vorpremiere; a Jahresausgabe carries no edition label (`null`). */
export function editionLabel(edition: "vorpremiere" | "jahresausgabe", cutoffLocal: string, year: number): string | null {
  if (edition === "jahresausgabe") return null;
  return t("edition.preview", { date: fmtDate(dateOfLocal(cutoffLocal), year).toUpperCase() });
}

export function yearPhrase(edition: "vorpremiere" | "jahresausgabe", year: number): string {
  return edition === "vorpremiere" ? t("yearPhrase.vorpremiere") : t("yearPhrase.jahresausgabe", { year });
}

/** Two-digit exhibit number: 5 → „05“. */
export function exhibitNo(n: number): string {
  return String(n).padStart(2, "0");
}
