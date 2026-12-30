import { defineStrings } from "@/lib/i18n";

export const homeStrings = defineStrings({
  de: {
    greeting: { night: "Gute Nacht", morning: "Guten Morgen", day: "Guten Tag", evening: "Guten Abend" },
    resume: "Weiterhören",
    openHistory: "Verlauf öffnen",
    start: {
      title: "Was möchtest du heute hören?",
      body: "Sobald du Musik hörst, kannst du hier direkt weitermachen.",
      search: "Musik suchen",
      library: "Meine Bibliothek",
    },
    personalMixes: {
      title: "Aus deinem Hörverlauf",
      link: "Hörprofil",
      label: "Deine persönlichen Mixe",
    },
    personal: {
      title: "Für dich zusammengestellt",
      radarLink: "Release Radar",
      mixes: "Deine Mixe",
      radar: "Dein Release Radar",
      radarSubtitle: "Neue Titel von deinen Künstlern",
      loading: "Persönliche Musik wird geladen",
      newCount: (count: number) => `${count} neu`,
      emptyTitle: "Deine Mixe entstehen beim Hören",
      emptyBody: "Höre Musik und folge Künstlern, dann stellen wir hier persönliche Mixe und dein Release Radar zusammen.",
      discover: "Neue Musik entdecken",
    },
    because: {
      title: "Weil du es gern hörst",
      link: "Deine Radios",
      label: "Empfehlungen zu deiner Musik",
    },
    more: {
      title: "Lust auf etwas Neues?",
      discover: "Entdecken",
      discoverHint: "Radios, Charts, Neuerscheinungen und Playlists.",
      moods: "Stimmungs-Radios",
      moodsHint: "Musik für Fokus, Chill, Workout und Party.",
    },
  },
  en: {
    greeting: { night: "Good night", morning: "Good morning", day: "Good afternoon", evening: "Good evening" },
    resume: "Jump back in",
    openHistory: "Open history",
    start: {
      title: "What do you want to hear today?",
      body: "Once you’ve listened to music, you can pick up right here.",
      search: "Search music",
      library: "My library",
    },
    personalMixes: {
      title: "From your listening history",
      link: "Listening profile",
      label: "Your personal mixes",
    },
    personal: {
      title: "Made for you",
      radarLink: "Release Radar",
      mixes: "Your mixes",
      radar: "Your Release Radar",
      radarSubtitle: "New tracks from your artists",
      loading: "Loading your personal music",
      newCount: (count) => `${count} new`,
      emptyTitle: "Your mixes take shape as you listen",
      emptyBody: "Listen to music and follow artists, and we’ll put together personal mixes and your Release Radar here.",
      discover: "Discover new music",
    },
    because: {
      title: "Because you listened",
      link: "Your stations",
      label: "Recommendations based on your music",
    },
    more: {
      title: "In the mood for something new?",
      discover: "Discover",
      discoverHint: "Stations, charts, new releases and playlists.",
      moods: "Mood radio",
      moodsHint: "Music for focus, chill, workouts and parties.",
    },
  },
});
