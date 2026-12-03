/** Number, date and text formatting of the Hörjahr exhibition (spec §4.3, German). */
import { t } from "./strings";

export const MONTHS_DE = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
] as const;

export const MONTHS_SHORT_DE = ["JAN", "FEB", "MÄR", "APR", "MAI", "JUN", "JUL", "AUG", "SEP", "OKT", "NOV", "DEZ"] as const;

export const WEEKDAYS_SHORT_DE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;

const intFormatter = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0, useGrouping: "always" });

function assertFinite(value: number, what: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Hörjahr-Format: ${what} ist keine endliche Zahl (${String(value)}).`);
  }
}

/** `14212` → „14.212“. */
export function fmtInt(value: number): string {
  assertFinite(value, "Ganzzahl");
  return intFormatter.format(Math.round(value));
}

/** One decimal, German comma: `1.1667` → „1,2“. */
export function fmtDecimal(value: number, digits = 1): string {
  assertFinite(value, "Dezimalzahl");
  return new Intl.NumberFormat("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

/**
 * Short durations for labels: ≥ 10 h → „912 Std.“, ≥ 1 h → „6 Std. 12 Min.“, else „47 Min.“.
 * Mono labels uppercase them („912 STD.“).
 */
export function fmtDuration(sec: number): string {
  assertFinite(sec, "Dauer");
  if (sec < 0) throw new Error(`Hörjahr-Format: negative Dauer (${sec}).`);
  const totalMin = Math.round(sec / 60);
  if (sec >= 36000) return `${fmtInt(Math.round(sec / 3600))} Std.`;
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const min = totalMin % 60;
    return min === 0 ? `${h} Std.` : `${h} Std. ${min} Min.`;
  }
  return `${totalMin} Min.`;
}

/**
 * Durations in sentences: ≥ 10 h → „97 Stunden“, ≥ 1 h → „4 Std. 14 Min.“ (whole hours:
 * „4 Stunden“), else „58 Minuten“; singular „1 Stunde“, „1 Minute“.
 */
export function fmtDurationLong(sec: number): string {
  assertFinite(sec, "Dauer");
  if (sec < 0) throw new Error(`Hörjahr-Format: negative Dauer (${sec}).`);
  const totalMin = Math.round(sec / 60);
  const hours = (h: number) => `${fmtInt(h)} ${h === 1 ? "Stunde" : "Stunden"}`;
  if (sec >= 36000) return hours(Math.round(sec / 3600));
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const min = totalMin % 60;
    return min === 0 ? hours(h) : `${h} Std. ${min} Min.`;
  }
  return `${totalMin} ${totalMin === 1 ? "Minute" : "Minuten"}`;
}

/**
 * Listening time as one headline figure: whole minutes below an hour („20 Minuten“), else
 * rounded hours („283 Stunden“ for 282.6 h; Android `LoggeRythmWrappedFormat.listening` rounds
 * the same way). Never „0 Stunden“.
 */
export function listeningAmount(sec: number): { n: number; unit: "hours" | "minutes" } {
  assertFinite(sec, "Hörzeit");
  if (sec < 0) throw new Error(`Hörjahr-Format: negative Hörzeit (${sec}).`);
  const minutes = Math.round(sec / 60);
  if (minutes < 60) return { n: minutes, unit: "minutes" };
  return { n: Math.round(sec / 3600), unit: "hours" };
}

/** Listening time in a sentence: „283 Stunden“, „1 Stunde“, „20 Minuten“, „1 Minute“. */
export function fmtListening(sec: number): string {
  const { n, unit } = listeningAmount(sec);
  if (unit === "minutes") return `${fmtInt(n)} ${n === 1 ? "Minute" : "Minuten"}`;
  return `${fmtInt(n)} ${n === 1 ? "Stunde" : "Stunden"}`;
}

/** Whole hours, for display numerals: `3283200` → „912“. */
export function fmtHoursNumber(sec: number): string {
  assertFinite(sec, "Dauer");
  return fmtInt(Math.round(sec / 3600));
}

function parseLocalDate(date: string): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!match) throw new Error(`Hörjahr-Format: ungültiges Datum ${JSON.stringify(date)}.`);
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

/** „14. März“, or „14. März 2025“ when the year differs from the exhibition year. */
export function fmtDate(date: string, exhibitionYear: number): string {
  const { y, m, d } = parseLocalDate(date);
  const base = `${d}. ${MONTHS_DE[m - 1]}`;
  return y === exhibitionYear ? base : `${base} ${y}`;
}

/** Day + month name, uppercase, for mono labels: „14. MÄRZ“. */
export function fmtDateMono(date: string, exhibitionYear: number): string {
  return fmtDate(date, exhibitionYear).toUpperCase();
}

/** „02:41“ from minutes since local midnight. */
export function fmtMinuteOfDay(minute: number): string {
  assertFinite(minute, "Uhrzeit");
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** „02:41“ from an ISO local datetime (`2026-03-14T02:41:07+01:00`). */
export function fmtTimeOf(atLocal: string): string {
  const match = /T(\d{2}):(\d{2})/.exec(atLocal);
  if (!match) throw new Error(`Hörjahr-Format: ungültige Uhrzeit ${JSON.stringify(atLocal)}.`);
  return `${match[1]}:${match[2]}`;
}

/** „02:41:07“ from an ISO local datetime. */
export function fmtTimeSecondsOf(atLocal: string): string {
  const match = /T(\d{2}):(\d{2}):(\d{2})/.exec(atLocal);
  if (!match) throw new Error(`Hörjahr-Format: ungültige Uhrzeit ${JSON.stringify(atLocal)}.`);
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
  return `${WEEKDAYS_SHORT_DE[weekdayOf(date)]}, ${fmtDate(date, exhibitionYear)}`;
}

export function quote(title: string): string {
  return `„${title}“`;
}

export function monthName(month: number): string {
  const name = MONTHS_DE[month - 1];
  if (!name) throw new Error(`Hörjahr-Format: Monat ${month} existiert nicht.`);
  return name;
}

export function monthShort(month: number): string {
  const name = MONTHS_SHORT_DE[month - 1];
  if (!name) throw new Error(`Hörjahr-Format: Monat ${month} existiert nicht.`);
  return name;
}

/** „STAND 2. DEZEMBER“ for a Vorpremiere; a Jahresausgabe carries no edition label (`null`). */
export function editionLabel(edition: "vorpremiere" | "jahresausgabe", cutoffLocal: string, year: number): string | null {
  if (edition === "jahresausgabe") return null;
  return t("edition.preview", { date: fmtDate(dateOfLocal(cutoffLocal), year).toUpperCase() });
}

export function yearPhrase(edition: "vorpremiere" | "jahresausgabe", year: number): string {
  return edition === "vorpremiere" ? "dieses Jahr" : String(year);
}

/** Two-digit exhibit number: 5 → „05“. */
export function exhibitNo(n: number): string {
  return String(n).padStart(2, "0");
}
