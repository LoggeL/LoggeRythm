import { defineStrings } from "@/lib/i18n";

/** Messages after following or unfollowing an artist. */
export const followStrings = defineStrings({
  de: {
    followed: "Künstler gefolgt.",
    unfollowed: "Nicht mehr gefolgt.",
    failed: "Aktion fehlgeschlagen.",
  },
  en: {
    followed: "Artist followed.",
    unfollowed: "Artist unfollowed.",
    failed: "That didn’t work.",
  },
});
