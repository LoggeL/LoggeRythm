import { defineStrings } from "../i18n";

/** Month and weekday names as the exhibition prints them. */
export const calendarStrings = defineStrings<Readonly<Record<"months" | "monthsShort" | "weekdaysShort", readonly string[]>>>({
  de: {
    months: [
      "Januar", "Februar", "März", "April", "Mai", "Juni",
      "Juli", "August", "September", "Oktober", "November", "Dezember",
    ],
    monthsShort: ["JAN", "FEB", "MÄR", "APR", "MAI", "JUN", "JUL", "AUG", "SEP", "OKT", "NOV", "DEZ"],
    weekdaysShort: ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"],
  },
  en: {
    months: [
      "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December",
    ],
    monthsShort: ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"],
    weekdaysShort: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  },
});
