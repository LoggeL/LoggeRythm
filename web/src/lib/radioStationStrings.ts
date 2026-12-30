import { defineStrings } from "./i18n";

/** Names of radio stations. Moods are keyed by the tag in the address, station types by their kind. */
export const radioStationStrings = defineStrings({
  de: {
    moods: {
      chill: { title: "Chill-Radio", hint: "Zurücklehnen und durchatmen" },
      focus: { title: "Fokus-Radio", hint: "Konzentriert bleiben" },
      workout: { title: "Workout-Radio", hint: "Tempo für Training und Lauf" },
      party: { title: "Party-Radio", hint: "Laut, hell, tanzbar" },
    },
    types: {
      song: "Song-Radio",
      genre: "Genre-Radio",
      mood: "Stimmungs-Radio",
      tag: "Künstler-Radio",
      playlist: "Playlist-Radio",
      liked: "Radio",
    },
    /** Radio that starts from a song or playlist. */
    from: (title: string) => `Radio – ${title}`,
    /** Radio of a genre or tag. */
    named: (name: string) => `${name}-Radio`,
    likedTitle: "Lieblingssongs",
    likedContext: "Lieblingssongs-Radio",

    invalidTracks: "Die Titelliste für dieses Radio ist ungültig.",
    invalidSong: "Der Starttitel für das Radio ist ungültig.",
    invalidGenre: "Das Genre für dieses Radio ist ungültig.",
    invalidPlaylist: "Die Playlist für dieses Radio ist ungültig.",
  },
  en: {
    moods: {
      chill: { title: "Chill radio", hint: "Lean back and take a breath" },
      focus: { title: "Focus radio", hint: "Stay in the zone" },
      workout: { title: "Workout radio", hint: "Pace for workouts and runs" },
      party: { title: "Party radio", hint: "Loud, bright, danceable" },
    },
    types: {
      song: "Song radio",
      genre: "Genre radio",
      mood: "Mood radio",
      tag: "Artist radio",
      playlist: "Playlist radio",
      liked: "Radio",
    },
    from: (title) => `Radio – ${title}`,
    named: (name) => `${name} radio`,
    likedTitle: "Liked Songs",
    likedContext: "Liked Songs radio",

    invalidTracks: "The track list for this station is invalid.",
    invalidSong: "The song this station starts from is invalid.",
    invalidGenre: "The genre for this station is invalid.",
    invalidPlaylist: "The playlist for this station is invalid.",
  },
});
