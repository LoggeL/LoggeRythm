import { defineStrings } from "@/lib/i18n";

/** State of a Spotify import in lists and notifications. */
export const importJobStrings = defineStrings({
  de: {
    noResult: (id: string, status: string) => `Import ${id} hat kein Ergebnis (Status: ${status}).`,
    queued: "Wartet auf Start…",
    reading: "Liest die Titel von Spotify…",
    progress: (processed: number, total: number, matched: number) =>
      `${processed}/${total} abgeglichen · ${matched} gefunden`,
    done: (matched: number, total: number) => `Fertig · ${matched}/${total} Titel gefunden`,
    failed: (cause: string) => `Fehlgeschlagen: ${cause}`,
    noServerError: "ohne Fehlermeldung vom Server",
    finishedNotice: (title: string, matched: number, total: number) =>
      `Spotify-Import fertig: ${title} (${matched}/${total} Titel). Abholen unter Suche → Spotify-Import.`,
    failedNotice: (title: string, cause: string) => `Spotify-Import fehlgeschlagen: ${title}. ${cause}`,
    pollFailed: (cause: string) => `Spotify-Importe konnten nicht abgefragt werden: ${cause}`,
  },
  en: {
    noResult: (id, status) => `Import ${id} has no result (status: ${status}).`,
    queued: "Waiting to start…",
    reading: "Reading the tracks from Spotify…",
    progress: (processed, total, matched) => `${processed}/${total} checked · ${matched} found`,
    done: (matched, total) => `Done · ${matched}/${total} tracks found`,
    failed: (cause) => `Failed: ${cause}`,
    noServerError: "without an error message from the server",
    finishedNotice: (title, matched, total) =>
      `Spotify import finished: ${title} (${matched}/${total} tracks). Pick it up under Search → Spotify import.`,
    failedNotice: (title, cause) => `Spotify import failed: ${title}. ${cause}`,
    pollFailed: (cause) => `Couldn’t check your Spotify imports: ${cause}`,
  },
});
