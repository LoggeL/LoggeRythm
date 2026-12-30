import { defineStrings } from "@/lib/i18n";

const word = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Listening profile: figures, heatmaps, rankings and recent plays. */
export const listeningStatsStrings = defineStrings({
  de: {
    choosePeriod: "Zeitraum wählen",
    yearInSound: "Hörjahr",
    loading: "Hörprofil wird geladen",
    loadFailed: "Dein Hörprofil konnte nicht geladen werden.",
    refreshFailed: (cause: string) => `Aktualisierung fehlgeschlagen: ${cause}`,
    retry: "Erneut versuchen",
    retrying: "Wird geladen…",
    /** `shown` is the count as displayed, formatted for the active language. */
    plays: (count: number, shown: string | number) => `${shown} ${count === 1 ? "Wiedergabe" : "Wiedergaben"}`,
    empty: {
      title: (period: string) => `Noch keine Wiedergaben (${period})`,
      body: "Spiel Musik ab, dann füllt sich dein Rückblick.",
      discover: "Musik entdecken",
    },

    exhibition: {
      eyebrow: "Die Ausstellung",
      title: (year: number) => `Dein Hörjahr ${year}`,
      body: "Sechzehn Exponate aus deinen Plays – als Story, als Rundgang und als Drucke.",
      open: "Ausstellung öffnen",
    },
    figures: {
      label: "Hörprofil-Kennzahlen",
      listeningTime: "Hörzeit",
      tracks: "Verschiedene Titel",
      artists: "Künstler",
      newArtists: (shown: string) => `+${shown} neu entdeckt`,
      currentStreak: "Aktuelle Serie",
      longestStreak: "Längste Serie",
      days: (days: number) => `${days} ${days === 1 ? "Tag" : "Tage"}`,
    },
    heatmaps: {
      label: "Hörzeiten-Heatmaps",
      hours: "Tageszeit (24 Std.)",
      hoursChart: "Verteilung der Wiedergaben über 24 Stunden",
      hour: (hour: string) => `${hour}:00 Uhr`,
      peak: (hour: string) => `Peak: ${hour}`,
      weekdaysTitle: "Wochentage",
      weekdaysChart: "Verteilung der Wiedergaben nach Wochentag",
      favorite: (day: string) => `Favorit: ${day}`,
      /** Monday first, like the data. */
      weekdays: ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"],
    },

    rankings: {
      tracks: "Meistgehörte Titel",
      artists: "Meistgehörte Künstler",
      albums: "Meistgehörte Alben",
      empty: "In diesem Zeitraum sind noch keine Wiedergaben erfasst.",
      play: (title: string) => `${title} abspielen`,
      playTop: (count: number) => `Top ${count} abspielen`,
      saveTopTracks: "Top-Titel als Playlist speichern",
      save: "Als Playlist speichern",
      queueName: (period: string) => `Top-Titel (${period})`,
      playlistName: (count: number, period: string) => `Meine Top ${count} (${period})`,
      playlistDescription: "Aus deinem LoggeRythm-Rückblick erstellt",
      invalidTrackId: (id: string) => `keine gültige Titel-ID (${id})`,
      trackFailure: (title: string, cause: string) => `„${title}“ (${cause})`,
      tracksFailed: (count: number, failures: string) =>
        `${count} Titel konnten nicht geladen werden: ${failures}`,
      playFailed: (cause: string) => `Top-Titel konnten nicht abgespielt werden: ${cause}`,
      loadFailed: (cause: string) => `Top-Titel konnten nicht geladen werden: ${cause}`,
    },

    recent: {
      title: "Zuletzt gehört",
      count: (count: number) => `${count} Titel`,
      play: (title: string, artist: string) => `${title} von ${artist} abspielen`,
      showLess: "Weniger anzeigen",
      showAll: (count: number) => `Alle ${count} anzeigen`,
      justNow: "Gerade eben",
      minutesAgo: (minutes: number) => `vor ${minutes} Min.`,
      hoursAgo: (hours: number) => `vor ${hours} Std.`,
    },
  },
  en: {
    choosePeriod: "Choose a period",
    yearInSound: "Year in Sound",
    loading: "Loading listening profile",
    loadFailed: "Couldn’t load your listening profile.",
    refreshFailed: (cause) => `Couldn’t refresh: ${cause}`,
    retry: "Try again",
    retrying: "Loading…",
    plays: (count, shown) => `${shown} ${word(count, "play", "plays")}`,
    empty: {
      title: (period) => `No plays yet (${period})`,
      body: "Play some music and your recap will fill up.",
      discover: "Discover music",
    },

    exhibition: {
      eyebrow: "The exhibition",
      title: (year) => `Your Year in Sound ${year}`,
      body: "Sixteen exhibits made from your plays – as a story, as a tour and as prints.",
      open: "Open the exhibition",
    },
    figures: {
      label: "Listening profile figures",
      listeningTime: "Listening time",
      tracks: "Different tracks",
      artists: "Artists",
      newArtists: (shown) => `+${shown} newly discovered`,
      currentStreak: "Current streak",
      longestStreak: "Longest streak",
      days: (days) => `${days} ${word(days, "day", "days")}`,
    },
    heatmaps: {
      label: "Listening time heatmaps",
      hours: "Time of day (24 h)",
      hoursChart: "Plays over 24 hours",
      hour: (hour) => `${hour}:00`,
      peak: (hour) => `Peak: ${hour}`,
      weekdaysTitle: "Days of the week",
      weekdaysChart: "Plays by day of the week",
      favorite: (day) => `Favorite: ${day}`,
      weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    },

    rankings: {
      tracks: "Most played tracks",
      artists: "Most played artists",
      albums: "Most played albums",
      empty: "No plays recorded in this period yet.",
      play: (title) => `Play ${title}`,
      playTop: (count) => `Play top ${count}`,
      saveTopTracks: "Save top tracks as a playlist",
      save: "Save as playlist",
      queueName: (period) => `Top tracks (${period})`,
      playlistName: (count, period) => `My top ${count} (${period})`,
      playlistDescription: "Created from your LoggeRythm recap",
      invalidTrackId: (id) => `no valid track ID (${id})`,
      trackFailure: (title, cause) => `“${title}” (${cause})`,
      tracksFailed: (count, failures) =>
        `${count} ${word(count, "track", "tracks")} couldn’t be loaded: ${failures}`,
      playFailed: (cause) => `Couldn’t play the top tracks: ${cause}`,
      loadFailed: (cause) => `Couldn’t load the top tracks: ${cause}`,
    },

    recent: {
      title: "Recently played",
      count: (count) => `${count} ${word(count, "track", "tracks")}`,
      play: (title, artist) => `Play ${title} by ${artist}`,
      showLess: "Show less",
      showAll: (count) => `Show all ${count}`,
      justNow: "Just now",
      minutesAgo: (minutes) => `${minutes} min ago`,
      hoursAgo: (hours) => `${hours} h ago`,
    },
  },
});
