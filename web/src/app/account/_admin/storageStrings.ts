import { defineStrings } from "@/lib/i18n";

/** "Speicher" section: track cache and merging of duplicate likes. */
export const storageStrings = defineStrings({
  de: {
    title: "Speicher",
    retention: (days: number) =>
      `Titel, die ${days} Tage nicht gespielt wurden, werden automatisch gelöscht. Lieblingssongs und Titel in Playlists bleiben erhalten.`,
    noRetention: "Es ist keine automatische Löschung eingerichtet.",
    description: "Belegung des Titel-Caches auf dem Server.",
    loading: "Speicher wird geladen",
    data: "Die Speicherdaten",
    tracks: "Titel",
    usedByTracks: "Belegt durch Titel",
    free: "Frei",
    total: "Gesamt",
    usage: "Speicherauslastung",
    usedOf: (used: string, total: string, free: string) => `${used} von ${total} belegt · ${free} frei`,
    cleanup: {
      action: "Jetzt aufräumen",
      title: "Speicher jetzt aufräumen?",
      confirm: "Aufräumen",
      body: "Lange nicht gespielte Titel werden vom Server gelöscht. Sie werden beim nächsten Abspielen erneut geladen.",
      done: (tracks: number, freed: string) => `${tracks} Titel entfernt (${freed} frei).`,
      nothing: "Nichts zu entfernen.",
      failed: (cause: string) => `Aufräumen fehlgeschlagen: ${cause}`,
    },
    duplicates: {
      title: "Song-Duplikate zusammenführen",
      description: "Doppelte Likes per ISRC – bevorzugt Album vor EP vor Single. Ergänzt fehlende ISRCs.",
      action: "Jetzt zusammenführen",
      busy: "Wird geprüft…",
      doneWithErrors: (errors: number, removed: number) =>
        `Zusammenführung mit ${errors} Fehler(n) abgeschlossen (${removed} Duplikate entfernt).`,
      done: (removed: number, groups: number) =>
        `${removed} doppelte Likes in ${groups} Song-Gruppe(n) zusammengeführt.`,
      nothing: "Keine doppelten Likes gefunden.",
      failed: (cause: string) => `Zusammenführen fehlgeschlagen: ${cause}`,
      scanned: "Likes geprüft",
      removed: "Duplikate entfernt",
      likesBackfilled: "Like-ISRCs ergänzt",
      playlistsBackfilled: "Playlist-ISRCs",
      errors: (count: number, first: string) => `${count} Fehler bei Deezer-Abfragen (erster Fehler: ${first})`,
    },
  },
  en: {
    title: "Storage",
    retention: (days) =>
      `Tracks that haven’t been played for ${days} ${days === 1 ? "day" : "days"} are deleted automatically. Liked Songs and tracks in playlists are kept.`,
    noRetention: "No automatic cleanup is set up.",
    description: "How much space the track cache uses on the server.",
    loading: "Loading storage",
    data: "The storage data",
    tracks: "Tracks",
    usedByTracks: "Used by tracks",
    free: "Free",
    total: "Total",
    usage: "Storage usage",
    usedOf: (used, total, free) => `${used} of ${total} used · ${free} free`,
    cleanup: {
      action: "Clean up now",
      title: "Clean up storage now?",
      confirm: "Clean up",
      body: "Tracks that haven’t been played for a long time are deleted from the server. They’re fetched again the next time they’re played.",
      done: (tracks, freed) => `${tracks} ${tracks === 1 ? "track" : "tracks"} removed (${freed} freed).`,
      nothing: "Nothing to remove.",
      failed: (cause) => `Couldn’t clean up: ${cause}`,
    },
    duplicates: {
      title: "Merge duplicate songs",
      description: "Duplicate likes by ISRC – prefers album over EP over single. Fills in missing ISRCs.",
      action: "Merge now",
      busy: "Checking…",
      doneWithErrors: (errors, removed) =>
        `Merge finished with ${errors} ${errors === 1 ? "error" : "errors"} (${removed} ${removed === 1 ? "duplicate" : "duplicates"} removed).`,
      done: (removed, groups) =>
        `${removed} duplicate ${removed === 1 ? "like" : "likes"} in ${groups} song ${groups === 1 ? "group" : "groups"} merged.`,
      nothing: "No duplicate likes found.",
      failed: (cause) => `Couldn’t merge: ${cause}`,
      scanned: "Likes checked",
      removed: "Duplicates removed",
      likesBackfilled: "Like ISRCs added",
      playlistsBackfilled: "Playlist ISRCs",
      errors: (count, first) =>
        `${count} ${count === 1 ? "error" : "errors"} in Deezer requests (first error: ${first})`,
    },
  },
});
