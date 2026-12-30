import { defineStrings } from "@/lib/i18n";

/** Station shelves on the Discover page. */
export const radioStationsStrings = defineStrings({
  de: {
    onAir: "On Air",
    paused: "Pausiert",
    playing: "Läuft gerade",
    radio: "Radio",
    by: (artist: string) => `Radio · ${artist}`,
    /** Read out after the visible text of a station link. */
    open: "öffnen",
    openRadio: "Radio öffnen",
    openRadioWith: (artist: string) => `Radio mit ${artist} öffnen`,

    personal: {
      title: "Für dich gemacht",
      description: "Radios auf Basis deiner zuletzt gehörten Titel.",
      shelf: "Radios zu deinen letzten Songs",
      empty: "Dein persönliches Radio beginnt mit einem Song.",
      emptyBody: "Sobald du Musik hörst, findest du hier passende Stationen.",
      search: "Musik suchen",
    },
    moods: "Stimmungs-Radios",
    genres: {
      title: "Genre-Radios",
      open: (name: string) => `Genre ${name} öffnen`,
      discover: (name: string) => `${name} entdecken`,
      empty: "Zurzeit sind keine Genres verfügbar.",
      emptyBody: "Die Stimmungs-Radios weiter oben funktionieren trotzdem.",
    },
  },
  en: {
    onAir: "On air",
    paused: "Paused",
    playing: "Playing now",
    radio: "Radio",
    by: (artist) => `Radio · ${artist}`,
    open: "open",
    openRadio: "Open radio",
    openRadioWith: (artist) => `Open radio with ${artist}`,

    personal: {
      title: "Made for you",
      description: "Stations based on your recent listening.",
      shelf: "Stations from your recent songs",
      empty: "Your personal radio starts with a song.",
      emptyBody: "Once you’ve listened to music, you’ll find matching stations here.",
      search: "Search music",
    },
    moods: "Mood radio",
    genres: {
      title: "Genre radio",
      open: (name) => `Open ${name} genre`,
      discover: (name) => `Discover ${name}`,
      empty: "No genres available right now.",
      emptyBody: "The mood stations above still work.",
    },
  },
});
