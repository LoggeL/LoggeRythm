import { defineStrings } from "./i18n";

/** Too many requests: which areas are affected and when to try again. */
export const rateLimitStrings = defineStrings({
  de: {
    search: "Suche",
    list: (labels: readonly string[]) =>
      labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} und ${labels[labels.length - 1]}`,
    retryIn: (scope: string, seconds: number) =>
      `${scope}: Anfragelimit erreicht – bitte in ${seconds} ${seconds === 1 ? "Sekunde" : "Sekunden"} erneut versuchen.`,
    retryNow: (scope: string) =>
      `${scope}: Anfragelimit war vorübergehend erreicht – du kannst es jetzt erneut versuchen.`,
    retrySoon: (scope: string) => `${scope}: Anfragelimit erreicht – bitte kurz warten und erneut versuchen.`,
  },
  en: {
    search: "Search",
    list: (labels) => {
      if (labels.length < 3) return labels.join(" and ");
      return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
    },
    retryIn: (scope, seconds) =>
      `${scope}: request limit reached. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`,
    retryNow: (scope) => `${scope}: the request limit was reached for a moment. You can try again now.`,
    retrySoon: (scope) => `${scope}: request limit reached. Wait a moment and try again.`,
  },
});
