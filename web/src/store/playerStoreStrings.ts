import { defineStrings } from "@/lib/i18n";

/** The player store with its saved session and the local listening history. */
export const playerStoreStrings = defineStrings({
  de: {
    queueNotChanged: (cause: string) => `Warteschlange nicht geändert: ${cause}`,
    changedDuringPartyStart:
      "Die Warteschlange hat sich während des Party-Starts geändert; die Party übernimmt den Stand vom Server.",
    suggestionsOnlyLocal:
      "Smart-Shuffle-Empfehlungen lassen sich nur in der lokalen Warteschlange entfernen.",

    history: {
      expectedList: "Eine Liste zuletzt gehörter Titel",
      privacyDetailsMissing:
        "Privatsphäre nicht prüfbar: Fehlerdetails der Wiedergabeeinstellungen fehlen.",
      privacySettingsMissing: "Privatsphäre nicht prüfbar: Wiedergabeeinstellungen fehlen.",
      notSavedPrivacyUnknown: (cause: string) =>
        `Hörverlauf nicht gespeichert. Privatsphäre konnte nicht geprüft werden: ${cause}`,
      offline: "Du bist offline. Dein Hörverlauf bleibt auf diesem Gerät.",
      saveFailed: (cause: string) => `Hörverlauf konnte nicht gespeichert werden: ${cause}`,
    },

    // Damaged browser storage
    stored: (key: string, detail: string) => `Lokale Daten "${key}": ${detail}`,
    storedExpected: (what: string) => `${what} wurde erwartet.`,
    storedTrackInvalid: (position: number) => `Titel an Position ${position} hat ein ungültiges Format.`,
    session: {
      otherAccount: "Konto-ID der Wiedergabesitzung stimmt nicht überein.",
      expectedTracks: "Eine Titelliste",
      expectedObject: "Ein Sitzungsobjekt wurde erwartet.",
      version: (expected: number, found: string) =>
        `Version ${expected} wurde erwartet, gefunden: ${found}.`,
      userId: '"userId" muss eine nicht leere Zeichenkette sein.',
      origins: (field: string, length: number) =>
        `"${field}" muss ${length} Einträge mit "manual" oder "context" enthalten.`,
      queueContext: '"queueContext" muss eine Zeichenkette oder null sein.',
      index: (found: string, length: number) =>
        `"index" ${found} liegt außerhalb einer Warteschlange mit ${length} Titeln.`,
      currentTime: (found: string) =>
        `"currentTime" muss eine nicht negative Zahl sein, gefunden: ${found}.`,
      radioStation: "Die gespeicherte Radiostation ist ungültig.",
      flags: '"shuffle" und "radioActive" müssen Wahrheitswerte sein.',
      unknownEntry: (position: number) =>
        `"originalQueue" enthält an Position ${position} einen unbekannten Eintrag.`,
      entriesOnce: '"originalQueue" muss jeden Eintrag aus "queue" genau einmal enthalten.',
      lengths: (original: number, queue: number) =>
        `"originalQueue" hat ${original} Titel, "queue" hat ${queue}.`,
      indexesOnce:
        '"originalQueue" braucht in "originalIndexes" jede Position der Warteschlange genau einmal.',
      indexMismatch: (position: number) =>
        `"originalQueue" stimmt an Position ${position} nicht mit "originalIndexes" überein.`,
      trackMissing: (position: number) =>
        `"originalQueue" enthält an Position ${position} einen Titel, der in "queue" fehlt.`,
    },
  },
  en: {
    queueNotChanged: (cause) => `Queue not changed: ${cause}`,
    changedDuringPartyStart:
      "The queue changed while the Jam was starting, so the Jam uses the version from the server.",
    suggestionsOnlyLocal: "Smart Shuffle recommendations can only be removed from the local queue.",

    history: {
      expectedList: "A list of recently played tracks",
      privacyDetailsMissing: "Couldn’t check your privacy: the error details of the playback settings are missing.",
      privacySettingsMissing: "Couldn’t check your privacy: the playback settings are missing.",
      notSavedPrivacyUnknown: (cause) =>
        `Listening history not saved. Couldn’t check your privacy settings: ${cause}`,
      offline: "You’re offline. Your listening history stays on this device.",
      saveFailed: (cause) => `Couldn’t save the listening history: ${cause}`,
    },

    stored: (key, detail) => `Local data "${key}": ${detail}`,
    storedExpected: (what) => `${what} was expected.`,
    storedTrackInvalid: (position) => `The track at position ${position} has an invalid format.`,
    session: {
      otherAccount: "The playback session belongs to a different account ID.",
      expectedTracks: "A list of tracks",
      expectedObject: "A session object was expected.",
      version: (expected, found) => `Version ${expected} was expected, found: ${found}.`,
      userId: '"userId" must be a non-empty string.',
      origins: (field, length) => `"${field}" must contain ${length} entries of "manual" or "context".`,
      queueContext: '"queueContext" must be a string or null.',
      index: (found, length) =>
        `"index" ${found} is outside a queue with ${length} ${length === 1 ? "track" : "tracks"}.`,
      currentTime: (found) => `"currentTime" must be a non-negative number, found: ${found}.`,
      radioStation: "The saved radio station is invalid.",
      flags: '"shuffle" and "radioActive" must be true or false.',
      unknownEntry: (position) => `"originalQueue" has an unknown entry at position ${position}.`,
      entriesOnce: '"originalQueue" must contain every entry of "queue" exactly once.',
      lengths: (original, queue) =>
        `"originalQueue" has ${original} ${original === 1 ? "track" : "tracks"}, "queue" has ${queue}.`,
      indexesOnce: '"originalQueue" needs every queue position exactly once in "originalIndexes".',
      indexMismatch: (position) =>
        `"originalQueue" doesn’t match "originalIndexes" at position ${position}.`,
      trackMissing: (position) =>
        `"originalQueue" has a track at position ${position} that is missing in "queue".`,
    },
  },
});
