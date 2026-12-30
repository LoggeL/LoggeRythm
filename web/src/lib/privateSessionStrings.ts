import { defineStrings } from "./i18n";

export const privateSessionStrings = defineStrings({
  de: {
    endsInHours: (hours: number, minutes: number) => `endet in ${hours} Std. ${minutes} Min.`,
    endsInMinutes: (minutes: number) => `endet in ${minutes} Min.`,
  },
  en: {
    endsInHours: (hours, minutes) => `ends in ${hours} h ${minutes} min`,
    endsInMinutes: (minutes) => `ends in ${minutes} min`,
  },
});
