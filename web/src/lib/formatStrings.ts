import { defineStrings } from "./i18n";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many} ago`;

export const formatStrings = defineStrings({
  de: {
    today: "heute",
    yesterday: "gestern",
    daysAgo: (days: number) => `vor ${days} ${days === 1 ? "Tag" : "Tagen"}`,
    weeksAgo: (weeks: number) => `vor ${weeks} ${weeks === 1 ? "Woche" : "Wochen"}`,
    monthsAgo: (months: number) => `vor ${months} ${months === 1 ? "Monat" : "Monaten"}`,
  },
  en: {
    today: "today",
    yesterday: "yesterday",
    daysAgo: (days) => plural(days, "day", "days"),
    weeksAgo: (weeks) => plural(weeks, "week", "weeks"),
    monthsAgo: (months) => plural(months, "month", "months"),
  },
});
