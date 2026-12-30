import { defineStrings } from "@/lib/i18n";

/** The page of one mix. `feeds` names the home feed the mix comes from. */
export const mixStrings = defineStrings({
  de: {
    mix: "Mix",
    eyebrow: "Für dich gemixt",
    feeds: {
      because: "Empfehlungen zu deiner Musik",
      personal: "Aus deinem Hörverlauf",
      mixes: "Deine Mixe",
    },
    offline: "Dein Mix wird geladen, sobald du wieder online bist.",
    signInTitle: "Melde dich an, um deine Mixe zu hören",
    signInBody: "Mixe werden aus der Musik zusammengestellt, die du hörst.",
    notFound: "Playlist nicht gefunden",
    notFoundBody: "Dieser Mix gehört nicht mehr zu deinen aktuellen Empfehlungen.",
    toHome: "Zur Startseite",
    moreOptions: "Weitere Optionen für diesen Mix",
    empty: "Diese Playlist ist leer",
    emptyBody: "Höre mehr Musik, damit dieser Mix gefüllt werden kann.",
    discoverMusic: "Musik entdecken",
  },
  en: {
    mix: "Mix",
    eyebrow: "Mixed for you",
    feeds: {
      because: "Recommendations based on your music",
      personal: "From your listening history",
      mixes: "Your mixes",
    },
    offline: "Your mix will load as soon as you’re back online.",
    signInTitle: "Sign in to listen to your mixes",
    signInBody: "Mixes are put together from the music you listen to.",
    notFound: "Playlist not found",
    notFoundBody: "This mix is no longer part of your current recommendations.",
    toHome: "Go to Home",
    moreOptions: "More options for this mix",
    empty: "This playlist is empty",
    emptyBody: "Listen to more music to fill this mix.",
    discoverMusic: "Discover music",
  },
});
