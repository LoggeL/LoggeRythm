import { defineStrings } from "./i18n";

const list = (tag: string, names: string[]) => new Intl.ListFormat(tag, { type: "conjunction" }).format(names);

/** Offline downloads, their storage on this device, the offline worker and the availability marker. */
export const offlineStrings = defineStrings({
  de: {
    unsupported: "Dieser Browser unterstützt keine Offline-Downloads.",
    busy: "Ein Offline-Download wird bereits verarbeitet.",
    saved: (name: string, tracks: number, lyrics: number) =>
      `„${name}“: ${tracks} Titel${lyrics === 1 ? " und 1 Songtext" : lyrics > 1 ? ` und ${lyrics} Songtexte` : ""} offline gespeichert.`,
    manifestInvalid: "Die Titelliste für den Download ist ungültig.",
    playlistChanged: "Die Playlist hat sich geändert. Lade die Seite neu und versuche es noch einmal.",

    indexInvalid: 'Lokale Daten "sf_downloads": Ein Verzeichnis von Offline-Playlists wurde erwartet.',
    entryInvalid: (id: string) => `Lokale Daten "sf_downloads": Offline-Playlist "${id}" hat ein ungültiges Format.`,
    legacyCollections: (names: string[]) => {
      const quoted = list("de", names.map((name) => `„${name}“`));
      return (
        (names.length === 1
          ? `Die Offline-Sammlung ${quoted} stammt aus einer älteren App-Version ohne Titelliste. `
          : `Die Offline-Sammlungen ${quoted} stammen aus einer älteren App-Version ohne Titelliste. `) +
        "Entferne sie unter Bibliothek → Downloads und lade sie bei Bedarf neu herunter."
      );
    },
    legacyPlaylistGone: (name: string) =>
      `„${name}“ gibt es nicht mehr als Playlist, und dieser ältere Download nennt seine Titel nicht. ` +
      "Entfernen lässt er sich nur zusammen mit allen anderen Downloads über „Alle Offline-Downloads löschen“.",
    playlistWithoutTracks: "Die Playlist-Antwort enthält keine gültige Titelliste.",
    trackWithoutId: "Offline-Download: Ein Titel hat keine gültige ID.",
    tracksExpected: "Offline-Download: Eine Liste von Titeln wurde erwartet.",
    trackListChanged: (stored: number, current: number) =>
      `Die Titelliste hat sich geändert (${stored} offline gespeichert, ${current} aktuell).`,
    indexUpdateFailed: (causes: string) =>
      `Der Offline-Index konnte nicht aktualisiert werden: ${causes}. Für nicht mehr erreichbare Playlists steht "Alle Offline-Downloads löschen" in der Bibliothek bereit.`,
    audioRemoveFailed: (cause: string) => `Offline-Audio konnte nicht entfernt werden: ${cause}`,
    extrasRemoveFailed: (cause: string) =>
      `Audio-Downloads wurden entfernt; Offline-Cover/Songtexte konnten nicht entfernt werden: ${cause}`,
    nothingToDownload: "Die Playlist enthält keine Titel zum Herunterladen.",
    collectionCover: (cause: string) => `Cover der Sammlung: ${cause}`,
    storageFull: "Zu wenig Speicherplatz. Gib Speicher frei und versuche es erneut.",
    missing: ({ tracks, covers, total }: { tracks: number; covers: number; total: number }) => {
      const parts = [
        tracks ? (total === 1 || covers ? `${tracks} Titel` : `${tracks} von ${total} Titeln`) : "",
        covers ? `${covers} Cover` : "",
      ];
      return `${parts.filter(Boolean).join(" und ")} ${tracks + covers === 1 ? "fehlt" : "fehlen"}.`;
    },
    notStored: (id: string) => `Offline-Playlist "${id}" ist nicht gespeichert.`,
    needsTracks: (name: string) => `Offline-Playlist "${name}" benötigt ihre Titel zum Entfernen.`,
    needsTrackIds: (name: string) =>
      `Offline-Playlist "${name}" hat keine gespeicherten Titel-IDs. Lade sie erneut herunter, bevor du andere Offline-Playlists entfernst.`,
    trackFailed: (id: string, cause: string) => `Titel ${id}: ${cause}`,
    trackRestoreFailed: (id: string, cause: string) => `Titel ${id} konnte nicht wiederhergestellt werden: ${cause}`,
    removeIncomplete: (name: string, causes: string) =>
      `Offline-Playlist "${name}" konnte nicht vollständig entfernt werden: ${causes}`,

    lyricsWithoutId: "Offline-Songtext ohne Titel-ID.",
    lyricsDamaged: (id: string) => `Offline-Songtext für Titel ${id} ist beschädigt.`,
    lyricsUnreadable: (id: string, cause: string) =>
      `Offline-Songtext für Titel ${id} konnte nicht gelesen werden: ${cause}`,
    lyricsStorageUnavailable: "Der Offline-Speicher für Songtexte ist nicht verfügbar.",

    worker: {
      missing: "Die Registrierung enthält keinen Offline-Worker.",
      notActivated: "Der Offline-Worker wurde nach 30 Sekunden nicht aktiviert.",
      installFailed: "Der Offline-Worker konnte die Startseite oder ihre Dateien nicht installieren.",
      unsupported: "Dieser Browser unterstützt keine Service Worker für die Offline-Wiedergabe.",
      needsProduction: "Offline-Wiedergabe benötigt einen Produktionsbuild mit Service Worker.",
      noAnswer: "Die Prüfung des Offline-Starts hat nach 30 Sekunden nicht geantwortet.",
      invalidAnswer: "Ungültige Antwort des Offline-Workers.",
      unreadableAnswer: "Antwort des Offline-Workers konnte nicht gelesen werden.",
    },
    marker: {
      onDevice: "Offline auf diesem Gerät verfügbar",
      onDeviceShort: "Offline verfügbar",
      onServer: "Auf dem Server gespeichert",
      retry: (error: string) => `${error} Erneut versuchen.`,
      failed: (error: string) => `Cache-Status fehlgeschlagen: ${error}. Erneut versuchen.`,
      deviceFailed: (cause: string) => `Offline-Cache konnte nicht gelesen werden: ${cause}`,
      serverFailed: (cause: string) => `Server-Cache konnte nicht geladen werden: ${cause}`,
      serverInvalid: "API /cached-tracks: Eine Liste gültiger Titel-IDs wurde erwartet.",
    },
  },
  en: {
    unsupported: "This browser doesn’t support offline downloads.",
    busy: "Another offline download is still in progress.",
    saved: (name, tracks, lyrics) =>
      `Saved “${name}” offline: ${tracks} ${tracks === 1 ? "track" : "tracks"}${lyrics > 0 ? `, ${lyrics} with lyrics` : ""}.`,
    manifestInvalid: "The track list for the download is invalid.",
    playlistChanged: "The playlist has changed. Reload the page and try again.",

    indexInvalid: "Local data “sf_downloads”: expected a directory of offline playlists.",
    entryInvalid: (id) => `Local data “sf_downloads”: offline playlist “${id}” has an invalid format.`,
    legacyCollections: (names) => {
      const quoted = list("en", names.map((name) => `“${name}”`));
      return names.length === 1
        ? `The offline collection ${quoted} comes from an older app version without a track list. Remove it under Library → Downloads and download it again if you need it.`
        : `The offline collections ${quoted} come from an older app version without a track list. Remove them under Library → Downloads and download them again if you need them.`;
    },
    legacyPlaylistGone: (name) =>
      `“${name}” no longer exists as a playlist, and this older download doesn’t list its tracks. ` +
      "You can only remove it together with all other downloads using “Delete all offline downloads”.",
    playlistWithoutTracks: "The playlist response doesn’t contain a valid track list.",
    trackWithoutId: "Offline download: a track has no valid ID.",
    tracksExpected: "Offline download: expected a list of tracks.",
    trackListChanged: (stored, current) =>
      `The track list has changed (${stored} saved offline, ${current} now).`,
    indexUpdateFailed: (causes) =>
      `Couldn’t update the offline index: ${causes}. For playlists that can’t be reached anymore, use “Delete all offline downloads” in your library.`,
    audioRemoveFailed: (cause) => `Couldn’t remove the offline audio: ${cause}`,
    extrasRemoveFailed: (cause) => `Audio downloads were removed, but offline covers and lyrics couldn’t be: ${cause}`,
    nothingToDownload: "The playlist has no tracks to download.",
    collectionCover: (cause) => `Collection cover: ${cause}`,
    storageFull: "Not enough storage space. Free up some space and try again.",
    missing: ({ tracks, covers, total }) => {
      const parts = [
        tracks ? `${tracks}${total === 1 || covers ? "" : ` of ${total}`} ${(covers ? tracks : total) === 1 ? "track" : "tracks"}` : "",
        covers ? `${covers} ${covers === 1 ? "cover" : "covers"}` : "",
      ];
      return `${parts.filter(Boolean).join(" and ")} ${tracks + covers === 1 ? "is" : "are"} missing.`;
    },
    notStored: (id) => `Offline playlist “${id}” isn’t saved.`,
    needsTracks: (name) => `Offline playlist “${name}” needs its tracks before it can be removed.`,
    needsTrackIds: (name) =>
      `Offline playlist “${name}” has no saved track IDs. Download it again before you remove other offline playlists.`,
    trackFailed: (id, cause) => `Track ${id}: ${cause}`,
    trackRestoreFailed: (id, cause) => `Couldn’t restore track ${id}: ${cause}`,
    removeIncomplete: (name, causes) => `Couldn’t fully remove offline playlist “${name}”: ${causes}`,

    lyricsWithoutId: "Offline lyrics without a track ID.",
    lyricsDamaged: (id) => `The offline lyrics for track ${id} are damaged.`,
    lyricsUnreadable: (id, cause) => `Couldn’t read the offline lyrics for track ${id}: ${cause}`,
    lyricsStorageUnavailable: "Offline storage for lyrics isn’t available.",

    worker: {
      missing: "The registration contains no offline worker.",
      notActivated: "The offline worker wasn’t activated within 30 seconds.",
      installFailed: "The offline worker couldn’t install the home page or its files.",
      unsupported: "This browser doesn’t support service workers for offline playback.",
      needsProduction: "Offline playback needs a production build with a service worker.",
      noAnswer: "The offline start check didn’t respond within 30 seconds.",
      invalidAnswer: "Invalid response from the offline worker.",
      unreadableAnswer: "Couldn’t read the offline worker’s response.",
    },
    marker: {
      onDevice: "Available offline on this device",
      onDeviceShort: "Available offline",
      onServer: "Stored on the server",
      retry: (error) => `${error} Try again.`,
      failed: (error) => `Couldn’t check availability: ${error}. Try again.`,
      deviceFailed: (cause) => `Couldn’t read the offline cache: ${cause}`,
      serverFailed: (cause) => `Couldn’t load the server cache: ${cause}`,
      serverInvalid: "API /cached-tracks: expected a list of valid track IDs.",
    },
  },
});
